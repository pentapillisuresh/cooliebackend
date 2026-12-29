const { Booking, Service, User, Worker, Job, Payment, Category, Address, Review,Refund} = require('../models');
const { BOOKING_STATUS, PAYMENT_STATUS, JOB_STATUS } = require('../utils/constants');
const { generateRandomString, formatResponse, getPagination, getPagingData } = require('../utils/helpers');
const { Op } = require('sequelize');
const { createNotification } = require('./notificationController');
const { assignWorkerToBooking } = require('../utils/workerAssignment');
const crypto = require('crypto');

/**
 * Create a new booking
 */
exports.createBooking = async (req, res, next) => {
  try {
    const {
      serviceId,
      details,
      address,
      addressId,
      latitude,
      longitude,
      scheduledDate,
      scheduledTime,
      estimatedArrival,
      specialInstructions,
      servicePrice,
      GST,
      convenianceCharges,
      discountAmount,
      referrerDiscountAmount,
      totalAmount,
      groupId, // optional: for group bookings
    } = req.body;

    let finalAddress = address;
    let finalLat = latitude;
    let finalLng = longitude;

    // Validate service exists
    const service = await Service.findByPk(serviceId);
    if (!service) {
      return res.status(400).json({ error: 'Invalid service' });
    }


    if (addressId && (!address || !latitude || !longitude)) {
      const saved = await Address.findOne({
        where: { id: addressId, userId: req.user.id },
      });
      if (saved) {
        finalAddress = saved.addressLine;
        finalLat = saved.latitude;
        finalLng = saved.longitude;
      }
    }
    // Calculate total amount if not provided
    let finalAmount = totalAmount || service.basePrice || 0;

    // Create booking
    const booking = await Booking.create({
      userId: req.user.id,
      serviceId,
      details: details || {},
      addressId: addressId || null,
      address: finalAddress,
      latitude: finalLat,
      longitude: finalLng,
      scheduledDate,
      scheduledTime,
      estimatedArrival,
      specialInstructions,
      servicePrice,
      GST,
      convenianceCharges,
      discountAmount,
      referrerDiscountAmount,
      totalAmount: finalAmount,
      groupId: groupId || null,
      status: BOOKING_STATUS.PENDING,
      paymentStatus: PAYMENT_STATUS.PENDING,
    });

    res.status(201).json({
      success: true,
      data: booking,
    });
  } catch (error) {
    console.error('❌ Booking creation error:');
    console.error('Message:', error.message);
    console.error('Name:', error.name);
    console.error('SQL:', error.sql);
    console.error('Original error:', error.original);
    console.error('Parent error:', error.parent);
    console.error('Stack:', error.stack);

    next(error);
  }
};

exports.checkAvailability = async (req, res, next) => {
  try {
    const {
      serviceId,
      address,
      scheduledDate,
      scheduledTime,
    } = req.query;
console.log("bodys serviceId::",serviceId)
    let finalAddress = address;

    // Validate service exists
    const service = await Service.findByPk(serviceId);
    if (!service) {
      return res.status(400).json({ error: 'Invalid service' });
    }

    // Create booking
    const booking = await Booking.findOne({
      where: {
        userId: req.user.id,
        serviceId,
        address: finalAddress,
        scheduledDate,
        scheduledTime,
      }
    });
    // (could be added here)

    res.status(201).json({
      success: true,
      data: booking,
    });
  } catch (error) {
    console.error('❌ Booking creation error:');
    console.error('Message:', error.message);
    console.error('Name:', error.name);
    console.error('SQL:', error.sql);
    console.error('Original error:', error.original);
    console.error('Parent error:', error.parent);
    console.error('Stack:', error.stack);

    next(error);
  }
};

/**
 * Get all bookings for the authenticated user (with pagination)
 */
exports.getMyBookings = async (req, res, next) => {
  try {
    const { page, limit, status } = req.query;
    const { offset, limit: lim } = getPagination(page, limit);

    const where = { userId: req.user.id };

    if (status) {
      where.status = status;
    }

    const data = await Booking.findAndCountAll({
      where,
      include: [
        { model: Service, include: [{ model: Category }] },
        { model: Job, include: [{ model: Worker, include: [{ model: User, attributes: ['id', 'name', 'mobile'] }] }] },
        { model: Payment },
      ],
      order: [['scheduledDate', 'DESC'], ['scheduledTime', 'DESC']],
      offset,
      limit: lim,
    });

    const paginated = getPagingData(data, page, lim);

    res.status(200).json({
      success: true,
      data: paginated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get a single booking by ID (with full details)
 */
exports.getBookingById = async (req, res, next) => {
  try {
    const { id } = req.params;

    const booking = await Booking.findByPk(id, {
      include: [
        { model: Service, include: [{ model: Category }] },
        {
          model: Job,
          include: [
            {
              model: Worker,
              include: [{ model: User, attributes: ['id', 'name', 'mobile'] }],
            },
          ],
        },
        { model: Payment },
        { model: User, attributes: ['id', 'name', 'mobile'] },
      ],
    });

    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    // Authorization: only owner or admin
    if (req.user.role !== 'admin' && booking.userId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    res.status(200).json({
      success: true,
      data: booking,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update a booking (only if pending or postponed)
 */
exports.updateBooking = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updates = req.body;

    const booking = await Booking.findByPk(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    // Authorization
    if (req.user.role !== 'admin' && booking.userId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Can only update if pending or postponed
    if (![BOOKING_STATUS.PENDING, BOOKING_STATUS.POSTPONED].includes(booking.status)) {
      return res.status(400).json({ error: 'Booking cannot be modified in its current state' });
    }

    // Prevent changing status via this endpoint (use dedicated endpoints)
    delete updates.status;

    await booking.update(updates);

    res.status(200).json({
      success: true,
      data: booking,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Cancel a booking (soft delete) – only if not started/completed
 */
exports.cancelBooking = async (req, res, next) => {
  try {
    const { id } = req.params;

    const booking = await Booking.findByPk(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    // Authorization
    if (req.user.role !== 'admin' && booking.userId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Cannot cancel if already in progress, completed, or payment pending
    if ([
      BOOKING_STATUS.IN_PROGRESS,
      BOOKING_STATUS.COMPLETED,
      BOOKING_STATUS.PAYMENT_PENDING,
    ].includes(booking.status)) {
      return res.status(400).json({ error: 'Cannot cancel a booking that is already in progress or completed' });
    }

    // Cancel the booking
    await booking.update({ status: BOOKING_STATUS.CANCELLED });

    // Also cancel the associated job if exists and not completed
    const job = await Job.findOne({ where: { bookingId: booking.id } });
    if (job && ![JOB_STATUS.COMPLETED, JOB_STATUS.CANCELLED].includes(job.status)) {
      await job.update({ status: JOB_STATUS.CANCELLED });
    }

    res.status(200).json({
      success: true,
      message: 'Booking cancelled successfully',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Assign a worker to a booking (creates a job)
 */
exports.assignWorker = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { workerId } = req.body;

    if (!workerId) {
      return res.status(400).json({ error: 'Worker ID is required' });
    }

    // Check booking exists and is pending
    const booking = await Booking.findByPk(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    if (booking.status !== BOOKING_STATUS.PAYMENT_PAID) {
      return res.status(400).json({ error: 'Booking is not in PAYMENT_PAID state' });
    }

    // Check worker exists and is verified
    const worker = await Worker.findOne({ where: { id: workerId, isVerified: true } });
    if (!worker) {
      return res.status(404).json({ error: 'Verified worker not found' });
    }

    // Check if job already exists
    const existingJob = await Job.findOne({ where: { bookingId: booking.id } });
    if (existingJob) {
      return res.status(400).json({ error: 'A job is already assigned to this booking' });
    }

    // Create job
    const job = await Job.create({
      bookingId: booking.id,
      workerId: worker.id,
      status: JOB_STATUS.ASSIGNED,
      assignedAt: new Date(),
    });

    await createNotification(
      worker.userId,
      'New Job Assigned',
      `You have been assigned a new job for booking #${booking.id}.`,
      {
        bookingId: booking.id,
        jobId: job.id,
        type: 'job_assigned',
      },
      'job'
    );

    // Update booking status to accepted
    await booking.update({ status: BOOKING_STATUS.ASSIGNED });

    // (Optional) Send push notification to worker

    res.status(201).json({
      success: true,
      data: job,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin: Get all bookings (with filters and pagination)
 */
exports.getAllBookings = async (req, res, next) => {
  try {
    const { page, limit, status, userId, serviceId, fromDate, toDate } = req.query;
    const { offset, limit: lim } = getPagination(page, limit);

    const where = {};
    if (status) where.status = status;
    if (userId) where.userId = userId;
    if (serviceId) where.serviceId = serviceId;
    if (fromDate && toDate) {
      where.scheduledDate = { [Op.between]: [fromDate, toDate] };
    } else if (fromDate) {
      where.scheduledDate = { [Op.gte]: fromDate };
    } else if (toDate) {
      where.scheduledDate = { [Op.lte]: toDate };
    }

    const data = await Booking.findAndCountAll({
      where,
      include: [
        { model: User, attributes: ['id', 'name', 'mobile'] },
        { model: Service, include: [{ model: Category }] },
        { model: Job, include: [{ model: Worker, include: [{ model: User, attributes: ['id', 'name', 'mobile'] }] }] },
        { model: Payment },
      ],
      order: [['createdAt', 'DESC']],
      offset,
      limit: lim,
    });

    const paginated = getPagingData(data, page, lim);

    res.status(200).json({
      success: true,
      data: paginated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * User: Add/update group for a booking (for group bookings)
 */
exports.updateGroup = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { groupId } = req.body;

    if (!groupId) {
      return res.status(400).json({ error: 'Group ID is required' });
    }

    const booking = await Booking.findByPk(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    if (booking.userId !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (booking.status !== BOOKING_STATUS.PENDING) {
      return res.status(400).json({ error: 'Can only update group for pending bookings' });
    }

    await booking.update({ groupId });

    res.status(200).json({
      success: true,
      data: booking,
    });
  } catch (error) {
    next(error);
  }
};

// ═══════════════════════════════════════════════════════════════
// PATCH /api/bookings/:id/cancel
// Body: { reason, reasonDetails?, refundAmount? }
//   - reason        : required string
//   - reasonDetails : optional extended description
//   - refundAmount  : optional number; if omitted → full refundable balance
// ═══════════════════════════════════════════════════════════════
exports.cancelBookingWithReason = async (req, res, next) => {
  const t = await sequelize.transaction();

  try {
    const { id } = req.params;
    const { reason, reasonDetails, refundAmount } = req.body;

    // ─── 1. Validate reason ───
    if (!reason || !String(reason).trim()) {
      await t.rollback();
      return res.status(400).json({ error: 'Cancellation reason is required' });
    }
    const cleanReason = String(reason).trim();
    const cleanDetails = reasonDetails ? String(reasonDetails).trim() : null;

    // ─── 2. Load booking (row-locked) ───
    const booking = await Booking.findByPk(id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!booking) {
      await t.rollback();
      return res.status(404).json({ error: 'Booking not found' });
    }

    // ─── 3. Authorisation ───
    if (req.user.role !== 'admin' && String(booking.userId) !== String(req.user.id)) {
      await t.rollback();
      return res.status(403).json({ error: 'Access denied' });
    }

    // ─── 4. Guard already-finalised / non-cancellable statuses ───
    if ([
      BOOKING_STATUS.IN_PROGRESS,
      BOOKING_STATUS.COMPLETED,
      BOOKING_STATUS.ACCEPTED,
      BOOKING_STATUS.ARRIVED
    ].includes(booking.status)) {
      await t.rollback();
      return res.status(400).json({
        error: 'Cannot cancel a booking in progress or completed',
      });
    }

    if (booking.status === BOOKING_STATUS.CANCELLED) {
      await t.rollback();
      return res.status(409).json({ error: 'Booking is already cancelled' });
    }

    // ─── 5. Mark booking cancelled ───
    await booking.update(
      {
        status: BOOKING_STATUS.CANCELLED,
        cancellationReason: cleanReason,
        cancelledAt: new Date(),
      },
      { transaction: t }
    );

    // ─── 6. Cancel the associated job if still active ───
    const job = await Job.findOne({
      where: { bookingId: booking.id },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (job && ![JOB_STATUS.COMPLETED, JOB_STATUS.CANCELLED].includes(job.status)) {
      await job.update(
        {
          status: JOB_STATUS.CANCELLED,
          notes: `Booking cancelled (${req.user.role}): ${cleanReason}${
            cleanDetails ? ` — ${cleanDetails}` : ''
          }`,
        },
        { transaction: t }
      );
    }

    // ─── 7. Raise refund request ───
    let refund = null;
    let refundError = null;
    const raisedBy = req.user.role === 'admin' ? 'admin' : 'customer';

    // Lock payment row
    const payment = await Payment.findOne({
      where: { bookingId: booking.id, status: 'SUCCESS' },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!payment) {
      // No payment → nothing to refund. Not an error; allow cancellation.
      refundError = null;
    } else {
      // Guard against an existing active refund for this payment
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
        const refundable =
          Number(payment.amount || 0) -
          Number(payment.refundedAmount || 0) -
          Number(payment.reservedRefundAmount || 0);

        // Determine amount
        let amount =
          refundAmount !== undefined && refundAmount !== null
            ? Number(refundAmount)
            : refundable;

        // For customer cancellations, enforce a full refund of the refundable
        // balance (no partial). Admins can pass a partial amount explicitly.
        if (raisedBy === 'customer' && refundAmount !== undefined && refundAmount !== null) {
          amount = refundable;
        }

        if (!Number.isFinite(amount) || amount <= 0) {
          // No refundable balance — fine, just skip refund creation
          refundError = null;
        } else if (amount > refundable + 0.000001) {
          refundError = `Refund amount exceeds refundable balance (₹${refundable.toFixed(2)})`;
        } else {
          // Reserve the refund amount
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
              bookingId: booking.id,
              userId: booking.userId,
              razorpayPaymentId: payment.razorpayPaymentId,
              amount,
              reason: `Cancellation: ${cleanReason}${
                cleanDetails ? ` — ${cleanDetails}` : ''
              }`,
              initiatedBy: raisedBy === 'admin' ? 'admin' : 'customer',
              requestedBy: req.user.id,
              requestStatus: raisedBy === 'admin' ? 'approved' : 'requested',
              refundStatus: 'processing',
              receipt: `rf_${crypto.randomUUID()}`,
            },
            { transaction: t }
          );
        }
      }
    }

    // If refund creation encountered an error (over-refund, duplicate),
    // abort the whole cancellation so the client can retry with correct data.
    if (refundError) {
      await t.rollback();
      return res.status(400).json({
        error: `Booking could not be cancelled: ${refundError}`,
      });
    }

    await t.commit();

    return res.status(200).json({
      success: true,
      message: refund
        ? 'Booking cancelled and refund request raised.'
        : 'Booking cancelled.',
      data: {
        booking: {
          id: booking.id,
          status: booking.status,
          cancellationReason: booking.cancellationReason,
          cancelledAt: booking.cancelledAt,
        },
        job: job
          ? { id: job.id, status: job.status }
          : null,
        refund: refund
          ? {
              id: refund.id,
              amount: Number(refund.amount),
              requestStatus: refund.requestStatus,
              refundStatus: refund.refundStatus,
              receipt: refund.receipt,
            }
          : null,
      },
    });
  } catch (err) {
    try { await t.rollback(); } catch { /* already rolled back */ }
    next(err);
  }
};

// ─── NEW: Get booking status timeline ─────────────────────────────────
exports.getBookingTimeline = async (req, res, next) => {
  try {
    const { id } = req.params;
    const booking = await Booking.findByPk(id, {
      include: [
        { model: Job },
        { model: Payment },
        { model: Review },
      ],
    });
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    if (req.user.role !== 'admin' && booking.userId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Build timeline
    const timeline = [
      { event: 'Booking Created', timestamp: booking.createdAt, status: 'pending' },
    ];
    if (booking.status === 'accepted' || booking.status === 'in-progress') {
      const job = booking.Job;
      if (job) {
        timeline.push({ event: 'Worker Assigned', timestamp: job.assignedAt, status: 'assigned' });
        if (job.startedAt) {
          timeline.push({ event: 'Worker Started', timestamp: job.startedAt, status: 'in-progress' });
        }
      }
    }
    if (booking.status === 'completed' || booking.status === 'payment-pending') {
      const job = booking.Job;
      if (job && job.completedAt) {
        timeline.push({ event: 'Work Completed', timestamp: job.completedAt, status: 'completed' });
      }
    }
    if (booking.Payment && booking.Payment.status === 'paid') {
      timeline.push({ event: 'Payment Completed', timestamp: booking.Payment.paidAt, status: 'paid' });
    }
    if (booking.Review) {
      timeline.push({ event: 'Review Submitted', timestamp: booking.Review.createdAt, status: 'reviewed' });
    }
    if (booking.status === 'cancelled') {
      timeline.push({ event: 'Booking Cancelled', timestamp: booking.updatedAt, status: 'cancelled' });
    }
    res.status(200).json({ success: true, data: timeline });
  } catch (error) {
    next(error);
  }
};

// ─── NEW: Admin reassign worker ───────────────────────────────────────
exports.reassignWorker = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { workerId } = req.body;

    if (!workerId) {
      return res.status(400).json({ error: 'Worker ID is required' });
    }

    const booking = await Booking.findByPk(id);
    if (!booking) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    if (booking.status === BOOKING_STATUS.COMPLETED || booking.status === BOOKING_STATUS.ACCEPTED||
      booking.status === BOOKING_STATUS.PAYMENT_PENDING || booking.status === BOOKING_STATUS.ARRIVED ||
      booking.status === BOOKING_STATUS.CANCELLED ||booking.status === BOOKING_STATUS.ONTHEWAY) {
      return res.status(400).json({ error: 'Cannot reassign a completed or cancelled booking' });
    }

    const worker = await Worker.findOne({ where: { id: workerId, isVerified: true } });
    if (!worker) {
      return res.status(404).json({ error: 'Verified worker not found' });
    }

    let job = await Job.findOne({ where: { bookingId: booking.id } });
    if (job) {
      await job.update({
        workerId: worker.id,
        status: JOB_STATUS.ASSIGNED,
        assignedAt: new Date(),
        startedAt: null,
        completedAt: null,
        confirmationOtp: null,
        otpExpiry: null,
      });
    } else {
      job = await Job.create({
        bookingId: booking.id,
        workerId: worker.id,
        status: JOB_STATUS.ASSIGNED,
        assignedAt: new Date(),
      });

      await createNotification(
        worker.userId,
        'New Job Assigned',
        `You have been assigned a new job for booking #${booking.id}.`,
        {
          bookingId: booking.id,
          jobId: job.id,
          type: 'job_assigned',
        },
        'job'
      );

    }

    await booking.update({ status: BOOKING_STATUS.ASSIGNED });

    res.status(200).json({ success: true, data: { booking, job } });
  } catch (error) {
    next(error);
  }
};