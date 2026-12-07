const { Worker, Job, Booking, Service, Category, User } = require('../models');
const { Op } = require('sequelize');
const { JOB_STATUS, BOOKING_STATUS } = require('../utils/constants');
const { createNotification } = require('../controllers/notificationController');

/**
 * Convert time string "HH:MM" to minutes since midnight
 */
const timeToMinutes = (timeStr) => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * Check if a worker is free during the requested slot.
 */
const isWorkerAvailable = async (workerId, scheduledDate, scheduledTime, durationMins) => {
  const newStartMins = timeToMinutes(scheduledTime);
  const newEndMins = newStartMins + durationMins + 20;

  const conflictingJobs = await Job.findAll({
    where: {
      workerId,
      status: { [Op.notIn]: ['cancelled', 'completed', 'postponed'] },
    },
    include: [{
      model: Booking,
      required: true,
      where: { scheduledDate },
    }],
  });

  for (const job of conflictingJobs) {
    if (!job.Booking) continue;

    const existingStart = timeToMinutes(job.Booking.scheduledTime);
    const existingDuration = job.Booking.estimatedDurationMinutes || 60;
    const existingEnd = existingStart + existingDuration + 20;

    const overlaps = newStartMins < existingEnd && newEndMins > existingStart;
    if (overlaps) return false;
  }

  return true;
};

/**
 * Internal finder — returns { worker, reason } so callers know *why* it failed.
 */
const findCandidate = async (serviceId, scheduledDate, scheduledTime, location = null, excludeWorkerIds = []) => {
  const service = await Service.findByPk(serviceId, { include: [{ model: Category }] });
  if (!service) return { worker: null, reason: 'Service not found' };

  const serviceName = service.name.trim().toLowerCase();
  const duration = service.duration || 60;

  const workers = await Worker.findAll({
    where: {
      status: 'active',
      isVerified: true,
      ...(excludeWorkerIds.length > 0 && { id: { [Op.notIn]: excludeWorkerIds } }),
    },
  });
  if (!workers.length) return { worker: null, reason: 'No active, verified workers exist in the system' };

  const matchingWorkers = workers.filter((w) => {
    if (!w.profession) return false;
    return w.profession.split(',').map((s) => s.trim().toLowerCase()).includes(serviceName);
  });
  if (!matchingWorkers.length) {
    return { worker: null, reason: `No workers match the required profession: ${service.name}` };
  }

  const RADIUS_KM = 5;
  const getDistance = (lat1, lon1, lat2, lon2) => {
    if ([lat1, lon1, lat2, lon2].some((v) => v == null)) return Infinity;
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos((lat1 * Math.PI) / 180) *
              Math.cos((lat2 * Math.PI) / 180) *
              Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  let candidates = matchingWorkers;
  if (location?.latitude != null && location?.longitude != null) {
    candidates = candidates.filter((w) =>
      getDistance(location.latitude, location.longitude, w.latitude, w.longitude) <= RADIUS_KM
    );
    if (!candidates.length) {
      return { worker: null, reason: `No workers within ${RADIUS_KM}km of the booking location` };
    }
  }

  const availableWorkers = [];
  for (const w of candidates) {
    if (await isWorkerAvailable(w.id, scheduledDate, scheduledTime, duration)) {
      availableWorkers.push(w);
    }
  }
  if (!availableWorkers.length) {
    return { worker: null, reason: `All matching workers are busy on ${scheduledDate} at ${scheduledTime}` };
  }

  const tenDaysBefore = new Date(scheduledDate);
  tenDaysBefore.setDate(tenDaysBefore.getDate() - 10);
  const scheduleEnd = new Date(scheduledDate);
  scheduleEnd.setDate(scheduleEnd.getDate() + 1);

  const scored = await Promise.all(
    availableWorkers.map(async (worker) => {
      const recentJobs = await Job.count({
        where: {
          workerId: worker.id,
          createdAt: { [Op.gte]: tenDaysBefore, [Op.lt]: scheduleEnd },
          status: { [Op.notIn]: ['cancelled'] },
        },
      });
      return { worker, recentJobs, rating: Number(worker.rating) || 0 };
    }),
  );

  scored.sort((a, b) => {
    if (a.recentJobs !== b.recentJobs) return a.recentJobs - b.recentJobs;
    return b.rating - a.rating;
  });

  return { worker: scored[0]?.worker || null, reason: null };
};

/**
 * Find an available worker for a booking (Wraps findCandidate).
 */
const findAvailableWorker = async (serviceId, scheduledDate, scheduledTime, location = null) => {
  const { worker } = await findCandidate(serviceId, scheduledDate, scheduledTime, location, []);
  return worker;
};

/**
 * Assign a worker to a booking.
 */
const assignWorkerToBooking = async (booking, service, location = null) => {
  // Call internal finder to get both worker and failure reason
  const { worker, reason } = await findCandidate(
    booking.serviceId,
    booking.scheduledDate,
    booking.scheduledTime,
    location || { latitude: booking.latitude, longitude: booking.longitude },
    []
  );
 
  if (!worker) {
    // ─── Create a Job entry purely to record the failure ───
    const failedJob = await Job.create({
      bookingId: booking.id,
      workerId: null, // No worker assigned
      status: JOB_STATUS.CANCELLED, // Mark as cancelled/failed
      userLatitude: booking.latitude,
      userLongitude: booking.longitude,
      reason: `[AUTO-ASSIGN FAILED] ${reason}`,
      assignedAt: new Date(),
    });
    console.log(`⚠️ Assignment failed for booking ${booking.id}: ${reason}`);
    return null; // Or return failedJob if you want to expose it
  }

  // Create job normally
  const job = await Job.create({
    bookingId: booking.id,
    workerId: worker.id,
    status: JOB_STATUS.ASSIGNED,
    userLatitude: booking.latitude,
    userLongitude: booking.longitude,
    assignedAt: new Date(),
    reason: 'Auto-assigned based on distance, availability, and workload.',
  });
  
  await booking.update({ status: job.status });

  // ─── Emit socket events ────────────────────────────────────────
  const io = global.io;
  if (io) {
    await io.helpers.notifyWorkerOfJob(worker.id, booking.id, job);
    io.helpers.notifyUserOfJobUpdate(booking.userId, booking.id, 'accepted');
  }

  // ─── Also create in‑app notification ─────────────────────────
  await createNotification(
    worker.userId,
    'New Job Assigned',
    `You have been assigned to booking #${booking.id}`,
    { bookingId: booking.id, jobId: job.id },
    'job'
  );

  return job;
};

/**
 * Reassign a rejected job to the next best worker.
 */
const reassignJob = async (jobId, excludeWorkerIds = []) => {
  const job = await Job.findByPk(jobId, {
    include: [{ model: Booking, include: [{ model: Service }] }],
  });

  if (!job || !job.Booking) {
    throw new Error('Job or booking not found');
  }

  const { Booking: booking } = job;

  if (booking.status === 'cancelled') {
    return { reassigned: false, reason: 'Booking is cancelled' };
  }

  const { worker: newWorker, reason } = await findCandidate(
    booking.serviceId,
    booking.scheduledDate,
    booking.scheduledTime,
    { latitude: booking.latitude, longitude: booking.longitude },
    excludeWorkerIds,
  );

  if (!newWorker) {
    // Append the failure reason to the existing job's notes
    const currentNotes = job.notes ? `${job.notes}\n` : '';
    await job.update({
      reason: `${currentNotes}[REASSIGN FAILED] ${reason}`,
    });
    return { reassigned: false, reason };
  }

  // Reset job for new worker
  const currentNotes = job.notes ? `${job.notes}\n` : '';
  await job.update({
    workerId: newWorker.id,
    status: 'assigned',
    assignedAt: new Date(),
    confirmationOtp: Math.floor(100000 + Math.random() * 900000).toString(),
    completionOtp: Math.floor(100000 + Math.random() * 900000).toString(),
    startedAt: null,
    completedAt: null,
    reason: `${currentNotes}[REASSIGNED] from worker ${excludeWorkerIds.join(',')} to ${newWorker.id}`,
  });

  await booking.update({ status: 'assigned' });

  return { reassigned: true, worker: newWorker, job };
};

module.exports = {
  findAvailableWorker,
  assignWorkerToBooking,
  reassignJob,
  isWorkerAvailable,
};