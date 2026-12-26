const { Job, Booking, Worker, User, Service, Category, Payment, Refund } = require('../models');
const { JOB_STATUS, BOOKING_STATUS } = require('../utils/constants');
const { generateOTP, isOTPExpired, formatResponse } = require('../utils/helpers');
const { Op } = require('sequelize');
const { createNotification } = require('./notificationController');
const { messaging } = require('../config/firebase');
const { reassignJob } = require('../utils/workerAssignment');
const { completeJobWithRewards } = require('../services/rewardService');
const crypto = require('crypto');

/**
 * Helper: Get worker from authenticated user
 */
const getWorkerFromUser = async (userId) => {
  const worker = await Worker.findOne({ where: { userId: userId } });
  if (!worker) {
    throw new Error('Worker profile not found');
  }
  return worker;
};

/**
 * Get all jobs assigned to the authenticated worker (with filters)
 */
exports.getMyJobs = async (req, res, next) => {
  try {
    const worker = await getWorkerFromUser(req.user.id);
    const { status, page, limit } = req.query;
    const { offset, limit: lim } = require('../utils/helpers').getPagination(page, limit);

    const where = { workerId: worker.id };
    if (status) where.status = status;

    const data = await Job.findAndCountAll({
      where,
      include: [
        {
          model: Booking,
          include: [
            { model: User, attributes: ['id', 'name', 'mobile'] },
            { model: Service, include: [{ model: Category }] },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
      offset,
      limit: lim,
    });

    const paginated = require('../utils/helpers').getPagingData(data, page, lim);

    res.status(200).json({
      success: true,
      data: paginated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get a specific job by ID with full details
 */
exports.getJobById = async (req, res, next) => {
  try {
    const { id } = req.params;
    // const worker = await getWorkerFromUser(req.user.id);
    console.log("JOB::", id)
    const job = await Job.findByPk(id, {
      include: [
        {
          model: Booking,
          include: [
            { model: User, attributes: ['id', 'name', 'mobile'] },
            { model: Service, include: [{ model: Category }] },
          ],
        },
        { model: Worker, include: [{ model: User, attributes: ['id', 'name', 'mobile'] }] },
      ],
    });

    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    // Attach a computed `commissionPreview` for in-progress jobs
    // (so the worker sees what they'll earn before completing)
    const booking = job.Booking;
    const serviceAmount = parseFloat(booking?.servicePrice) || 0;
    const previewEarning = +(serviceAmount * 0.85).toFixed(2);
    const previewPlatformFee = +(serviceAmount * 0.15).toFixed(2);

    res.status(200).json({
      success: true,
      data: {
        ...job.toJSON(),
        commissionPreview: {
          serviceAmount,
          workerEarning: job.workerEarning ?? previewEarning,
          platformFee: job.platformFee ?? previewPlatformFee,
          rate: 0.85,
          isFinal: job.status === 'completed',
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Accept a job (worker) – changes status to ARRIVED and generates OTP
 */
exports.acceptJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const worker = await getWorkerFromUser(req.user.id);

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    // Check authorization
    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: 'This job is not assigned to you' });
    }

    // Can only accept if assigned
    if (job.status !== JOB_STATUS.ASSIGNED) {
      return res.status(400).json({ error: 'Job is not in assigned state' });
    }

    await job.update({
      status: JOB_STATUS.ACCEPTED,
    });

    // Update booking status to accepted
    await Booking.update({ status: BOOKING_STATUS.ACCEPTED }, { where: { id: job.bookingId } });

    await createNotification(
      id,
      'Worker Accepted',
      `Your booking #${job.bookingId} has been accepted by the worker.`,
      { bookingId: job.bookingId },
      'booking'
    );
    res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

exports.onTheWayJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const worker = await getWorkerFromUser(req.user.id);

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    // Check authorization
    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: 'This job is not assigned to you' });
    }

    // Can only accept if assigned
    if (job.status !== JOB_STATUS.ACCEPTED) {
      return res.status(400).json({ error: 'Job is not in accepted state' });
    }

    // Generate OTP for mutual confirmation
    const otp = generateOTP();
    const otpExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);    // 24 hours

    await job.update({
      status: JOB_STATUS.ONTHEWAY,
      startedAt: new Date(),
      confirmationOtp: otp,
      otpExpiry,

    });

    // Update booking status to accepted
    await Booking.update({ status: BOOKING_STATUS.ONTHEWAY }, { where: { id: job.bookingId } });

    res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Mark job as arrived at location (worker) – for transport/railway: train arrived
 */
exports.arriveAtLocation = async (req, res, next) => {
  try {
    const { id } = req.params;

    const job = await Job.findByPk(id);

    if (!job) {
      return res.status(404).json({
        error: 'Job not found',
      });
    }
    const booking = await Booking.findByPk(job.bookingId);
    if (!booking) {
      return res.status(404).json({
        error: 'booking not found',
      });
    }
    const worker = await Worker.findByPk(job.workerId);

    if (!worker) {
      return res.status(404).json({
        error: 'Worker not found',
      });
    }

    // Make sure the logged-in user owns this worker account
    if (worker.userId !== req.user.id) {
      return res.status(403).json({
        error: 'You are not authorized to update this job',
      });
    }

    // Can mark arrived only when assigned or already arrived
    if (
      ![JOB_STATUS.ASSIGNED, JOB_STATUS.ARRIVED, JOB_STATUS.ONTHEWAY].includes(job.status)
    ) {
      return res.status(400).json({
        error: 'Job cannot be marked as arrived',
      });
    }

    await job.update({
      status: JOB_STATUS.ARRIVED,
      workerLatitude: job.workerLatitude,
      workerLongitude: job.workerLongitude,
    });

    await worker.update({
      status: 'working',
    });

    await booking.update({
      status: BOOKING_STATUS.ARRIVED,
    });


    return res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

exports.generateCompleteOTP = async (req, res, next) => {
  try {
    const { id } = req.params;

    const job = await Job.findByPk(id);

    if (!job) {
      return res.status(404).json({
        error: 'Job not found',
      });
    }

    // Generate only if OTP doesn't already exist
    if (!job.completionOtp) {
      const completionOtp = Math.floor(
        100000 + Math.random() * 900000
      ).toString();

      await job.update({
        completionOtp,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Completion OTP generated successfully',
      data: {
        jobId: job.id,
        completionOtp: job.completionOtp,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.generateConfirmationOTP = async (req, res, next) => {
  try {
    const { id } = req.params;

    const job = await Job.findByPk(id);

    if (!job) {
      return res.status(404).json({
        error: 'Job not found',
      });
    }

    // Generate only if OTP doesn't already exist
    if (!job.confirmationOtp) {
      const confirmationOtp = Math.floor(
        100000 + Math.random() * 900000
      ).toString();

      await job.update({
        confirmationOtp,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Completion OTP generated successfully',
      data: {
        jobId: job.id,
        confirmationOtp: job.confirmationOtp,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Confirm OTP (mutual confirmation) – worker and passenger
 */
exports.confirmOTP = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { otp } = req.body;
    const worker = await getWorkerFromUser(req.user.id);

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Must be in arrived state
    if (job.status !== JOB_STATUS.ARRIVED) {
      return res.status(400).json({ error: 'Job is not in arrived state' });
    }

    // Check OTP
    if (job.confirmationOtp !== otp) {
      return res.status(400).json({ error: 'Invalid OTP' });
    }

    if (isOTPExpired(job.otpExpiry)) {
      return res.status(400).json({ error: 'OTP has expired' });
    }

    // Clear OTP and move to in-progress
    await job.update({
      status: JOB_STATUS.IN_PROGRESS,
      startedAt: new Date(),
      confirmationOtp: null,
      otpExpiry: null,
    });

    // Update booking status
    await Booking.update({ status: BOOKING_STATUS.IN_PROGRESS }, { where: { id: job.bookingId } });

    res.status(200).json({
      success: true,
      message: 'OTP confirmed successfully',
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Complete a job (worker)
 */
exports.completeJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { afterPhotos, notes, completionOtp } = req.body;
    const job = await Job.findByPk(id);

    if (!job) {
      return res.status(404).json({
        error: 'Job not found',
      });
    }

    // Job must be in progress
    if (job.status !== JOB_STATUS.IN_PROGRESS) {
      return res.status(400).json({
        error: 'Job is not in progress',
      });
    }

    // Validate OTP
    if (!completionOtp) {
      return res.status(400).json({
        error: 'Completion OTP is required',
      });
    }

    if (job.completionOtp !== completionOtp) {
      return res.status(401).json({
        error: 'Invalid completion OTP',
      });
    }

    // Find worker
    const worker = await Worker.findByPk(job.workerId);

    if (!worker) {
      return res.status(404).json({
        error: 'Worker not found',
      });
    }

    // Complete job
    await job.update({
      afterPhotos: afterPhotos || job.afterPhotos,
      notes: notes || job.notes,
    });


    // Save completion photos and notes before reward processing
    await job.update({
      afterPhotos: afterPhotos || job.afterPhotos,
      notes: notes || job.notes,
    });

    // Complete job and process worker rewards
    const rewardResult = await completeJobWithRewards(job.id);

    // Prevent duplicate completion
    if (rewardResult?.alreadyCompleted) {
      return res.status(400).json({
        error: 'Job already completed',
      });
    }
    // Increment worker's completed jobs
    await worker.increment('totalJobs');

    // Reload updated job
    await job.reload();

    return res.status(200).json({
      success: true,
      data: {
        job,
        rewards: {
          workerEarning: rewardResult?.workerEarning || 0,
          referralBonus: rewardResult?.referralBonus || null,
        },
      },
      message: rewardResult?.workerEarning
        ? `Job completed successfully. Worker earned ₹${rewardResult.workerEarning}.`
        : 'Job completed successfully',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Upload before/after photos (using multer middleware)
 * Expects req.uploadedFiles from upload middleware
 */
// backend/controllers/jobController.js
exports.uploadJobPhotos = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { type } = req.query; // 'before' | 'after'

    if (!['before', 'after'].includes(type)) {
      return res.status(400).json({ error: "Invalid type. Use ?type=before or after" });
    }

    const worker = await getWorkerFromUser(req.user.id);
    if (!worker) {
      return res.status(403).json({ error: "Worker profile not found" });
    }

    const job = await Job.findByPk(id);
    if (!job) return res.status(404).json({ error: "Job not found" });
    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: "Access denied" });
    }

    const files = req.uploadedFiles || [];
    if (files.length === 0) {
      return res.status(400).json({ error: "No files uploaded" });
    }

    const photoUrls = files.map((f) => f.fullUrl);

    // Append (do NOT overwrite) — frontend may upload one-at-a-time
    if (type === "before") {
      job.beforePhotos = [...(job.beforePhotos || []), ...photoUrls];
    } else {
      job.afterPhotos = [...(job.afterPhotos || []), ...photoUrls];
    }

    await job.save();

    return res.status(200).json({
      success: true,
      data: {
        photos: type === "before" ? job.beforePhotos : job.afterPhotos,
        type,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Worker updates their location (for live tracking)
 */
exports.updateLocation = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { latitude, longitude } = req.body;
    const worker = await getWorkerFromUser(req.user.id);

    if (!latitude || !longitude) {
      return res.status(400).json({ error: 'Latitude and longitude are required' });
    }

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    await job.update({
      workerLatitude: latitude,
      workerLongitude: longitude,
    });

    res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Get all jobs (with filters and pagination)
 */
exports.getAllJobs = async (req, res, next) => {
  try {
    const { page, limit, status, workerId, bookingId, fromDate, toDate } = req.query;
    const { offset, limit: lim } = require('../utils/helpers').getPagination(page, limit);

    const where = {};
    if (status) where.status = status;
    if (workerId) where.workerId = workerId;
    if (bookingId) where.bookingId = bookingId;
    if (fromDate && toDate) {
      where.createdAt = { [Op.between]: [fromDate, toDate] };
    } else if (fromDate) {
      where.createdAt = { [Op.gte]: fromDate };
    } else if (toDate) {
      where.createdAt = { [Op.lte]: toDate };
    }

    const data = await Job.findAndCountAll({
      where,
      include: [
        {
          model: Booking,
          include: [
            { model: User, attributes: ['id', 'name', 'mobile'] },
            { model: Service, include: [{ model: Category }] },
          ],
        },
        { model: Worker, include: [{ model: User, attributes: ['id', 'name', 'mobile'] }] },
      ],
      order: [['createdAt', 'DESC']],
      offset,
      limit: lim,
    });

    const paginated = require('../utils/helpers').getPagingData(data, page, lim);

    res.status(200).json({
      success: true,
      data: paginated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Reassign a job to a different worker
 */
exports.reassignJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { workerId } = req.body;

    if (!workerId) {
      return res.status(400).json({ error: 'Worker ID is required' });
    }

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    // Can only reassign if not completed or cancelled
    if ([JOB_STATUS.COMPLETED, JOB_STATUS.PENDING].includes(job.status)) {
      return res.status(400).json({ error: 'Cannot reassign a completed or cancelled job' });
    }

    const newWorker = await Worker.findByPk(workerId);
    if (!newWorker || !newWorker.isVerified) {
      return res.status(404).json({ error: 'Verified worker not found' });
    }

    await job.update({
      workerId,
      status: JOB_STATUS.ASSIGNED,
      assignedAt: new Date(),
      startedAt: null,
      completedAt: null,
      confirmationOtp: null,
      otpExpiry: null,
    });

    // Also update booking status back to pending or accepted
    await Booking.update({ status: BOOKING_STATUS.ACCEPTED }, { where: { id: job.bookingId } });

    res.status(200).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

exports.cancelJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    // const worker = await getWorkerFromUser(req.user.id);

    const job = await Job.findByPk(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }
    // if (job.workerId !== worker.id) {
    //   return res.status(403).json({ error: 'Access denied' });
    // }
    if ([JOB_STATUS.COMPLETED, JOB_STATUS.CANCELLED].includes(job.status)) {
      return res.status(400).json({ error: 'Job cannot be cancelled' });
    }

    await job.update({
      status: JOB_STATUS.CANCELLED,
      cancellationReason: reason,
      cancelledAt: new Date(),
    });

    // Update booking back to pending
    await Booking.update(
      { status: BOOKING_STATUS.PENDING },
      { where: { id: job.bookingId } }
    );

    res.status(200).json({ success: true, data: job });
  } catch (error) {
    next(error);
  }
};

// ─── NEW: Update worker rating after job completion ──────────────────
exports.updateJobRating = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { rating, feedback } = req.body;

    if (!rating || rating < 0 || rating > 5) {
      return res.status(400).json({ error: 'Rating must be between 0 and 5' });
    }

    const job = await Job.findByPk(id, {
      include: [{ model: Booking }],
    });
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    // Only the user who booked can rate
    if (job.Booking.userId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (job.status !== JOB_STATUS.COMPLETED) {
      return res.status(400).json({ error: 'Cannot rate an incomplete job' });
    }

    await job.update({ rating, feedback });

    // Update worker's average rating
    const worker = await Worker.findByPk(job.workerId);
    if (worker) {
      const allReviews = await Job.findAll({
        where: { workerId: worker.id, status: 'completed' },
        attributes: ['rating'],
      });
      const ratings = allReviews.map(j => j.rating).filter(r => r !== null);
      const avgRating = ratings.length > 0
        ? ratings.reduce((a, b) => a + b, 0) / ratings.length
        : 0;
      await worker.update({ rating: avgRating });
    }

    res.status(200).json({ success: true, data: job });
  } catch (error) {
    next(error);
  }
};

// ─── NEW: Get job history (status timeline) ──────────────────────────
exports.getJobHistory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const job = await Job.findByPk(id, {
      include: [{ model: Booking }],
    });
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }
    const worker = await getWorkerFromUser(req.user.id);
    if (req.user.role !== 'admin' && job.workerId !== worker.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Build history from job attributes and created/updated timestamps
    const history = [
      { status: JOB_STATUS.ASSIGNED, timestamp: job.assignedAt },
    ];
    if (job.startedAt) {
      history.push({ status: JOB_STATUS.ARRIVED, timestamp: job.startedAt });
    }
    if (job.completedAt) {
      history.push({ status: JOB_STATUS.COMPLETED, timestamp: job.completedAt });
    }
    if (job.status === JOB_STATUS.CANCELLED && job.cancelledAt) {
      history.push({ status: JOB_STATUS.CANCELLED, timestamp: job.cancelledAt });
    }
    res.status(200).json({ success: true, data: history });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/jobs/:id/reject
 * Worker rejects a job. Booking can either be cancelled or reassigned.
 */
exports.rejectJob = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason, reassign = true } = req.body;

    const worker = await Worker.findOne({ where: { userId: req.user.id } });
    if (!worker) {
      return res.status(403).json({ error: 'Worker profile not found' });
    }

    const job = await Job.findByPk(id, { include: [{ model: Booking }] });
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (job.workerId !== worker.id) {
      return res.status(403).json({ error: 'Not your job' });
    }

    if (job.status !== 'assigned' && job.status !== 'accepted') {
      return res.status(400).json({
        error: `Cannot reject a job in '${job.status}' state`,
      });
    }

    // 1. Log the rejection for audit
    await JobRejection.create({
      jobId: job.id,
      workerId: worker.id,
      reason: reason || null,
      rejectedAt: new Date(),
    });

    // 2. Mark the job as cancelled (this iteration)
    await job.update({
      status: 'cancelled',
      notes: `Rejected by worker ${worker.id}: ${reason || 'no reason'}`,
    });

    // 3. If reassign is requested, trigger the flow
    let reassignResult = null;
    if (reassign) {
      reassignResult = await reassignJob(job.id, [worker.id]);

      if (reassignResult.reassigned) {
        // 4. Notify new worker via socket
        const io = req.app.get('io');
        if (io) {
          io.to(`user-${reassignResult.worker.userId}`).emit('new-job-assigned', {
            bookingId: job.bookingId,
            jobId: job.id,
            jobData: { ...reassignResult.job.toJSON() },
            message: 'A reassigned job is available for you.',
          });

          // Notify the customer that a new worker is on the way
          io.to(`booking-${job.bookingId}`).emit('job-status-update', {
            bookingId: job.bookingId,
            jobStatus: 'assigned',
            bookingStatus: 'assigned',
            message: 'A new worker has been assigned to your booking.',
          });
        }

        return res.json({
          success: true,
          reassigned: true,
          workerId: reassignResult.worker.id,
          message: 'Job reassigned to a new worker.',
        });
      }

      // No worker found — cancel the booking entirely
      await job.Booking.update({
        status: 'cancelled',
        cancellationReason: `No available worker after rejection: ${reason || 'no reason'}`,
      });

      if (io) {
        io.to(`booking-${job.bookingId}`).emit('job-status-update', {
          bookingId: job.bookingId,
          jobStatus: 'cancelled',
          bookingStatus: 'cancelled',
          message: 'No workers available. Booking cancelled. Refund initiated.',
        });
      }

      return res.status(200).json({
        success: true,
        reassigned: false,
        reason: reassignResult.reason,
        message: 'No available worker found. Booking cancelled.',
      });
    }

    // Cancellation only
    await job.Booking.update({
      status: 'cancelled',
      cancellationReason: reason || 'Worker rejected the job',
    });

    return res.json({
      success: true,
      reassigned: false,
      message: 'Job cancelled.',
    });
  } catch (err) {
    next(err);
  }
};

// ═══════════════════════════════════════════════════════════════
// POST /api/jobs/:id/dispute
// Body: { reason, raisedBy? }
//   raisedBy = 'worker' | 'customer'  (optional; auto-detected if omitted)
// ═══════════════════════════════════════════════════════════════
exports.disputeJob = async (req, res, next) => {
  const t = await sequelize.transaction();

  try {
    const { id } = req.params;
    const { reason, raisedBy,refundAmount } = req.body;

    // ─── 1. Validate reason ───
    if (!reason || !String(reason).trim()) {
      await t.rollback();
      return res.status(400).json({ error: 'Dispute reason is required' });
    }
    const cleanReason = String(reason).trim();

    // ─── 2. Identify the actor (worker or customer) ───
    let worker = null;
    let raisedByResolved = raisedBy;

    if (raisedBy === 'worker') {
      worker = await Worker.findOne({ where: { userId: req.user.id } });
      if (!worker) {
        await t.rollback();
        return res.status(403).json({ error: 'Worker profile not found' });
      }
    } else if (raisedBy === 'customer') {
      raisedByResolved = 'customer';
    } else {
      // Auto-detect: worker profile exists → worker, else customer
      worker = await Worker.findOne({ where: { userId: req.user.id } });
      raisedByResolved = worker ? 'worker' : 'customer';
    }

    // ─── 3. Load job + its booking (row-locked) ───
    const job = await Job.findByPk(id, {
      include: [{ model: Booking, as: 'Booking' }], // alias must match your association
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!job) {
      await t.rollback();
      return res.status(404).json({ error: 'Job not found' });
    }

    const jobBooking = job.Booking || job.booking || null;
    if (!jobBooking) {
      await t.rollback();
      return res.status(404).json({ error: 'Booking not found for job' });
    }

    // ─── 4. Authorisation ───
    if (raisedByResolved === 'worker') {
      if (!worker || job.workerId !== worker.id) {
        await t.rollback();
        return res.status(403).json({ error: 'Not your job' });
      }
    } else {
      if (String(jobBooking.userId) !== String(req.user.id)) {
        await t.rollback();
        return res.status(403).json({ error: 'Not your booking' });
      }
    }

    // ─── 5. Prevent duplicate dispute on already-finalised jobs ───
    if (job.status === JOB_STATUS.DISPUTE) {
      await t.rollback();
      return res.status(409).json({ error: 'Job is already disputed' });
    }

    // ─── 6. Mark the job as disputed ───
    await job.update(
      {
        status: JOB_STATUS.DISPUTE,
        notes: `Dispute raised by ${raisedByResolved} (${req.user.id}): ${cleanReason}`,
      },
      { transaction: t }
    );

    // ─── 7. Cancel the booking ───
    await jobBooking.update(
      {
        status: BOOKING_STATUS.DISPUTE,
        cancellationReason: cleanReason || 'Job disputed',
      },
      { transaction: t }
    );

    // ─── 7. Raise refund request ───
    let refund = null;
    let refundError = null;

    // Lock the payment row so we can safely reserve the refundable amount
    const payment = await Payment.findOne({
      where: { bookingId: job.bookingId, status: 'SUCCESS' },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!payment) {
      refundError = 'Successful payment not found for this booking';
    } else {
      // Check there is no active refund already for this payment
      const existingRefund = await Refund.findOne({
        where: {
          paymentId: payment.id,
          requestStatus: ['requested', 'approved', 'submitted'],
        },
        transaction: t,
      });

      if (existingRefund) {
        refundError = 'A refund request already exists for this payment';
      } else {
        // Compute refundable balance (same formula as requestRefund controller)
        const refundable =
          Number(payment.amount || 0) -
          Number(payment.refundedAmount || 0) -
          Number(payment.reservedRefundAmount || 0);

        // Determine amount: use requested amount or full refundable
        let amount = refundAmount !== undefined && refundAmount !== null
          ? Number(refundAmount)
          : refundable;

        if (!Number.isFinite(amount) || amount <= 0) {
          refundError = 'No refundable amount available';
        } else if (amount > refundable + 0.000001) {
          refundError = `Refund amount exceeds refundable balance (₹${refundable.toFixed(2)})`;
        } else {
          // Reserve the refund amount so concurrent requests can't over-refund
          await payment.update(
            {
              reservedRefundAmount:
                Number(payment.reservedRefundAmount || 0) + amount,
            },
            { transaction: t }
          );

          // Create the refund request
          refund = await Refund.create(
            {
              paymentId: payment.id,
              bookingId: job.bookingId,
              userId: jobBooking.userId,
              razorpayPaymentId: payment.razorpayPaymentId,
              amount,
              reason: `Dispute: ${cleanReason}`,
              initiatedBy: raisedByResolved === 'worker' ? 'admin' : 'customer',
              requestedBy: req.user.id,
              requestStatus: 'requested',
              refundStatus: 'processing',
              receipt: `rf_${crypto.randomUUID()}`,
            },
            { transaction: t }
          );
        }
      }
    }

    // If refund creation failed, rollback everything
    if (refundError) {
      await t.rollback();
      return res.status(400).json({
        error: `Dispute could not be processed: ${refundError}`,
      });
    }

    await t.commit();

    return res.json({
      success: true,
      message: 'Job disputed and booking cancelled.',
      data: {
        jobId: job.id,
        bookingId: job.bookingId,
        status: job.status,
        bookingStatus: jobBooking.status,
        refund: {
          id: refund.id,
          amount: Number(refund.amount),
          requestStatus: refund.requestStatus,
          refundStatus: refund.refundStatus,
          receipt: refund.receipt,
        },
      },
    });
  } catch (err) {
    try { await t.rollback(); } catch { /* already rolled back */ }
    next(err);
  }
};