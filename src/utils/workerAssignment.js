const { Worker, Job, Booking, Service, Category, User } = require('../models');
const { Op, where } = require('sequelize');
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
 * Check if two time windows overlap
 */
const windowsOverlap = (start1, end1, start2, end2) => {
  return start1 < end2 && end1 > start2;
};

/**
 * Check if a worker is available on a given date and time window
 * @param {object} worker - Worker instance
 * @param {string} scheduledDate - YYYY-MM-DD
 * @param {string} scheduledTime - HH:MM (or HH:MM:SS)
 * @param {number} durationMinutes - Service duration in minutes
 * @returns {boolean} - true if available
 */

/**
 * Check if a worker is free during the requested slot.
 * Considers overlap: existing job's end time vs new job's start time.
 */
const isWorkerAvailable = async (workerId, scheduledDate, scheduledTime, durationMins) => {
  const newStartMins = timeToMinutes(scheduledTime);
  const newEndMins = newStartMins + durationMins + 20;

  // Find all jobs for this worker on this date that are NOT cancelled/completed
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
    const existingDuration = job.Booking.estimatedDurationMinutes || 60; // fallback
    const existingEnd = existingStart + existingDuration + 20;

    // Overlap check: newStart < existingEnd AND newEnd > existingStart
    const overlaps = newStartMins < existingEnd && newEndMins > existingStart;

    if (overlaps) return false;
  }

  return true;
};
/**
 * Find an available worker for a booking
 * @param {number} serviceId - Service ID
 * @param {string} scheduledDate - YYYY-MM-DD
 * @param {string} scheduledTime - HH:MM:SS
 * @param {object} location - { latitude, longitude } (optional)
 * @returns {Promise<Worker|null>}
 */

const findAvailableWorker = async (serviceId, scheduledDate, scheduledTime, location = null) => {
  // 1. Fetch service with category
  const service = await Service.findByPk(serviceId, {
    include: [{ model: Category }],
  });
  if (!service) return null;

  const serviceName = service.name.trim().toLowerCase();
  const duration = service.duration || 60;

  // 2. Fetch verified, active workers
  const workers = await Worker.findAll({
    where: { status: 'active', isVerified: true },
  });
  if (!workers.length) return null;

  // 3. Filter by profession (Point 1)
  const matchingWorkers = workers.filter((worker) => {
    if (!worker.profession) return false;
    const professions = worker.profession
      .split(',')
      .map((s) => s.trim().toLowerCase());
    return professions.includes(serviceName);
  });
  if (!matchingWorkers.length) return null;

  // 4. Filter by distance (Point 3) — within 5km
  const RADIUS_KM = 5;
  const getDistance = (lat1, lon1, lat2, lon2) => {
    if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return Infinity;
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  let candidates = matchingWorkers;

  if (location?.latitude != null && location?.longitude != null) {
    candidates = candidates.filter((worker) => {
      const dist = getDistance(
        location.latitude,
        location.longitude,
        worker.latitude,
        worker.longitude
      );
      return dist <= RADIUS_KM;
    });
  }
  if (!candidates.length) return null;

  // 5. Filter by availability (Point 2) — this must be awaited
  const availableWorkers = [];
  for (const worker of candidates) {
    const free = await isWorkerAvailable(worker.id, scheduledDate, scheduledTime, duration);
    if (free) availableWorkers.push(worker);
  }
  if (!availableWorkers.length) return null;

  // 6. Score each worker by workload + rating (Point 4)
  // Rule: Lowest jobs assigned, then highest rating
  const tenDaysAgo = new Date();
  tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);

  const scored = await Promise.all(
    availableWorkers.map(async (worker) => {
      // Count active/assigned jobs (excluding cancelled/completed)
      const activeJobs = await Job.count({
        where: {
          workerId: worker.id,
          createdAt: { [Op.gte]: tenDaysAgo },
          status: { [Op.notIn]: ['cancelled', 'completed', 'postponed'] },
        },
      });


      return {
        worker,
        activeJobs,
        rating: Number(worker.rating) || 0,
      };
    })
  );

  // Sort: fewest active jobs first, then highest rating
  scored.sort((a, b) => {
    if (a.activeJobs !== b.activeJobs) return a.activeJobs - b.activeJobs;
    return b.rating - a.rating;
  });

  // 7. Return the best candidate
  return scored[0]?.worker || null;
};

/**
 * Assign a worker to a booking
 * @param {object} booking - Booking instance
 * @param {object} service - Service instance (with Category)
 * @param {object} location - { latitude, longitude } (optional)
 * @returns {Promise<Job|null>}
 */
// At the top of the file, get the global io instance

// (Assuming io is stored globally in server.js: global.io = io)

const assignWorkerToBooking = async (booking, service, location = null) => {
  const worker = await findAvailableWorker(
    booking.serviceId,
    booking.scheduledDate,
    booking.scheduledTime,
    location || { latitude: booking.latitude, longitude: booking.longitude }
  );
  console.log("worker::", worker)
  if (!worker) return null;

  // Create job
  const job = await Job.create({
    bookingId: booking.id,
    workerId: worker.id,
    status: JOB_STATUS.ASSIGNED,
    userLatitude: booking.latitude,
    userLongitude: booking.longitude,
    assignedAt: new Date(),
  });
  await booking.update({ status: job.status });

  // ─── Emit socket events ────────────────────────────────────────
  const io = global.io; // from server.js
  if (io) {
    // Notify worker
    await io.helpers.notifyWorkerOfJob(worker.id, booking.id, job);
    // Notify user
    io.helpers.notifyUserOfJobUpdate(
      booking.userId,
      booking.id,
      'accepted',
    );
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
module.exports = {
  findAvailableWorker,
  assignWorkerToBooking,
  isWorkerAvailable,
};