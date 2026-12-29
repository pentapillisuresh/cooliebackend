const socketIO = require('socket.io');
const jwt = require('jsonwebtoken');
const { User, ChatMessage, Worker, Booking, Job, sequelize } = require('./models');
const { JOB_STATUS, BOOKING_STATUS } = require('./utils/constants');
const { generateOTP } = require('./utils/helpers');
const { reassignJob } = require('./utils/workerAssignment');
const { completeJobWithRewards } = require('./services/rewardService');
const admin = require('firebase-admin');
const { messaging } = require('./config/firebase');

// ─── In-memory stores ──────────────────────────────────────────
const activeUsers = new Map();       // socket.id -> userId
const userSockets = new Map();       // userId -> Set of socket ids
const bookingRooms = new Map();      // bookingId -> Set of userIds  ✅ declared


/**
 * Initialize Socket.io
 */
const initSocket = (server) => {
  const io = socketIO(server, {
    cors: {
      origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : '*',
      methods: ['GET', 'POST'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  // ─── Helper: check booking access ───────────────────────────
  const getBookingAccess = async (socket, bookingId) => {
    const booking = await Booking.findByPk(bookingId, {
      include: [{ model: Job }],
    });

    if (!booking) return { allowed: false, booking: null };
    if (socket.userRole === 'admin') return { allowed: true, booking };
    if (booking.userId === socket.userId) return { allowed: true, booking };

    const worker = await Worker.findOne({ where: { userId: socket.userId } });
    if (worker && booking.Job?.workerId === worker.id) {
      return { allowed: true, booking, worker };
    }

    return { allowed: false, booking };
  };

  // ─── Auth middleware ────────────────────────────────────────
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers.authorization?.replace('Bearer ', '');

      if (!token) return next(new Error('Authentication required'));

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findByPk(decoded.id);
      if (!user) return next(new Error('User not found'));

      socket.userId = user.id;
      socket.userRole = user.role;
      next();
    } catch (error) {
      next(new Error('Invalid token'));
    }
  });

  const getRecipientUserId = async (booking, socket) => {
    // If the sender is the customer → recipient is the assigned worker
    if (socket.userRole === 'user') {
      const worker = await Worker.findByPk(booking.Job?.workerId);
      return worker?.userId || null;
    }

    // If the sender is the worker → recipient is the customer
    if (socket.userRole === 'worker') {
      return booking.userId || null;
    }

    return null;
  };

  const sendOfflineNotification = async (userId, payload) => {
    const user = await User.findByPk(userId, { attributes: ['id', 'fcmToken'] });
    if (!user?.fcmToken) return;   // No device registered
    console.log("user::", user)
    console.log(" user Token::", user.fcmToken)
    // Only send push if the user has NO active socket
    const sockets = userSockets.get(userId);
    if (sockets && sockets.size > 0) return;   // Already online, skip

    const message = {
      token: user.fcmToken,
      notification: {
        title: 'New message',
        body: payload.message.slice(0, 100),
      },
      data: {
        type: 'chat',
        bookingId: String(payload.bookingId),
        messageId: String(payload.id),
      },
    };

    console.log("send chat notification::", message)
    try {
      const response = await messaging.send(message);
      console.log('Successfully sent message:', response);
      return response;
    } catch (error) {
      console.error('Error sending push notification:', error);
      throw error;
    }
  };

  // ─── Connection handler ─────────────────────────────────────
  io.on('connection', (socket) => {
    const userId = socket.userId;
    socket.join(`user-${userId}`);
    console.log(`🟢 User ${userId} connected (${socket.id})`);

    if (!userSockets.has(userId)) userSockets.set(userId, new Set());
    userSockets.get(userId).add(socket.id);
    activeUsers.set(socket.id, userId);

    // ─── Join booking room ─────────────────────────────────
    socket.on("join-booking", async ({ bookingId } = {}) => {
      if (!bookingId) return;

      try {
        const { allowed } = await getBookingAccess(
          socket,
          bookingId
        );

        if (!allowed) {
          return socket.emit("join-error", {
            bookingId,
            error: "Access denied",
          });
        }

        const room = `booking-${bookingId}`;

        await socket.join(room);

        socket.emit("joined-booking", {
          bookingId: Number(bookingId),
          success: true,
        });

      } catch (error) {
        socket.emit("join-error", {
          bookingId,
          error: "Server error",
        });
      }
    });
    // ─── Leave booking room ────────────────────────────────
    socket.on("leave-booking", ({ bookingId } = {}) => {
      if (!bookingId) return;

      socket.leave(`booking-${bookingId}`);
    });

    // ─── Worker location update ────────────────────────────

    socket.on("worker-location-update", async (data) => {
      try {
        const { bookingId, latitude, longitude, speed, heading } = data || {};

        if (
          !bookingId ||
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180
        ) {
          return;
        }

        const worker = await Worker.findOne({
          where: { userId: socket.userId },
        });

        if (!worker) return;

        const job = await Job.findOne({
          where: {
            bookingId,
            workerId: worker.id,
          },
        });

        if (!job || job.status !== "on-the-way") return;

        await job.update({
          workerLatitude: latitude,
          workerLongitude: longitude,
        });

        io.to(`booking-${bookingId}`).emit(
          "worker-location",
          {
            bookingId: Number(bookingId),
            workerId: worker.id,
            latitude,
            longitude,
            speed,
            heading,
            timestamp: new Date(),
          }
        );

      } catch (error) {
        console.error("Worker location error:", error);
      }
    });
    // ─── User location update ──────────────────────────────
    socket.on('update-user-location', async (data) => {
      const { bookingId, latitude, longitude } = data || {};
      try {
        if (
          !bookingId ||
          typeof latitude !== 'number' ||
          typeof longitude !== 'number' ||
          latitude < -90 || latitude > 90 ||
          longitude < -180 || longitude > 180
        ) {
          return;
        }
        const booking = await Booking.findByPk(bookingId);
        if (!booking) return;
        if (booking.userId !== socket.userId && socket.userRole !== 'admin') return;

        const job = await Job.findOne({ where: { bookingId } });
        if (!job) return;

        await job.update({ userLatitude: latitude, userLongitude: longitude });
        io.to(`booking-${bookingId}`).emit('user-location', {
          bookingId,
          latitude,
          longitude,
          timestamp: new Date(),
        });

      } catch (error) {
        console.error('Worker location update error:', error);
      }

    });
    // ─── Train tracking ────────────────────────────────────
    socket.on('update-train', async (data) => {
      try {
        const { bookingId, trainStatus, coachNumber, estimatedArrival } = data || {};
        if (!bookingId) return;

        const booking = await Booking.findByPk(bookingId, {
          include: [{ model: Job }],
        });
        if (!booking) return;

        const worker = await Worker.findOne({ where: { userId: socket.userId } });
        const isWorker = worker && booking.Job?.workerId === worker.id;
        if (!isWorker && socket.userRole !== 'admin') return;

        const details = booking.details || {};
        details.trainStatus = trainStatus;
        details.coachNumber = coachNumber;
        details.estimatedArrival = estimatedArrival;
        await booking.update({ details });

        io.to(`booking-${bookingId}`).emit('train-update', {
          bookingId,
          trainStatus,
          coachNumber,
          estimatedArrival,
        });
      } catch (error) {
        console.error('Train update error:', error);
      }
    });

    // ─── Job status change ─────────────────────────────────

    socket.on('job-status-change', async (data) => {
      // Handle each transition in its own transaction to keep it atomic,
      // but release the lock before reassigning (reassignment needs fresh DB reads).
      let t = await sequelize.transaction();

      let bookingIdNum, newJobStatus, newBookingStatus, message, reassignRequested, rejectedWorkerId;
      let rewardResult = null;   // ← holds workerEarning + referralBonus after completion

      try {
        const { bookingId, status, otp } = data || {};
        bookingIdNum = Number(bookingId);

        console.log('JOB STATUS CHANGE REQUEST:', {
          bookingId: bookingIdNum,
          status,
          userId: socket.userId,
        });

        if (!bookingIdNum || !status) {
          await t.rollback();
          return;
        }

        // ─── 1. Fetch booking + job ───
        const booking = await Booking.findByPk(bookingIdNum, {
          include: [{ model: Job }],
          transaction: t,
        });
        if (!booking) {
          await t.rollback();
          return;
        }

        // ─── 2. Authorization ───
        const worker = await Worker.findOne({
          where: { userId: socket.userId },
          transaction: t,
        });
        const isWorker = worker && booking.Job?.workerId === worker.id;

        if (!isWorker && socket.userRole !== 'admin') {
          console.warn('AUTH FAILED for job-status-change:', {
            socketUserId: socket.userId,
            workerId: worker?.id,
            jobWorkerId: booking.Job?.workerId,
            role: socket.userRole,
          });
          await t.rollback();
          return;
        }

        const job = booking.Job;
        if (!job) {
          await t.rollback();
          return;
        }

        // ─── 3. State Machine ───
        newJobStatus = job.status;
        newBookingStatus = booking.status;
        message = '';
        let jobUpdates = {};
        reassignRequested = false;
        rejectedWorkerId = worker?.id || null;

        switch (status) {
          case 'accepted':
            if (job.status !== 'assigned') {
              await t.rollback();
              return socket.emit('error', { message: 'Job must be in assigned state to accept' });
            }
            newJobStatus = 'accepted';
            newBookingStatus = 'accepted';
            message = 'Worker has accepted the job.';
            break;

          case 'on-the-way':
            if (job.status !== 'accepted') {
              await t.rollback();
              return socket.emit('error', { message: 'Job must be accepted before starting journey' });
            }
            newJobStatus = 'on-the-way';
            newBookingStatus = 'on-the-way';
            {
              const confirmOTP = generateOTP();
              const otpExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
              jobUpdates = {
                startedAt: new Date(),
                confirmationOtp: confirmOTP,
                otpExpiry,
              };
            }
            message = 'Worker is on the way.';
            break;

          case 'arrived':
            if (job.status !== 'on-the-way') {
              await t.rollback();
              return socket.emit('error', { message: 'Worker must be on the way to mark arrived' });
            }
            newJobStatus = 'arrived';
            newBookingStatus = 'arrived';
            message = 'Worker has arrived at the location.';
            break;

          case 'started':
            if (job.status !== 'arrived') {
              await t.rollback();
              return socket.emit('error', { message: 'Worker must arrive before starting work' });
            }
            if (!otp) {
              await t.rollback();
              return socket.emit('error', { message: 'Work-start OTP required' });
            }
            if (job.confirmationOtp !== otp) {
              await t.rollback();
              return socket.emit('error', { message: 'Invalid work-start OTP' });
            }
            {
              const completionOtp = Math.floor(100000 + Math.random() * 900000).toString();
              newJobStatus = 'in-progress';
              newBookingStatus = 'in-progress';
              jobUpdates = { completionOtp, confirmationOtp: null };
            }
            message = 'Work has started.';
            break;

          // ═══ COMPLETED — delegate to reward service ══════════

          case 'completed':
            // 1. Validate job status
            if (job.status !== 'in-progress') {
              await t.rollback();
              return socket.emit('error', {
                message: 'Work must be in progress to complete',
              });
            }

            // 2. Validate OTP
            if (!otp) {
              await t.rollback();
              return socket.emit('error', {
                message: 'Work-completion OTP required',
              });
            }

            if (job.completionOtp !== otp) {
              await t.rollback();
              return socket.emit('error', {
                message: 'Invalid work-completion OTP',
              });
            }

            // 3. Release outer transaction
            // Reward service manages its own transaction and locks.
            await t.rollback();

            // 4. Complete job and process rewards
            rewardResult = await completeJobWithRewards(job.id);

            // 5. Prevent duplicate completion
            if (rewardResult?.alreadyCompleted) {
              return socket.emit('error', {
                message: 'Job already completed',
              });
            }

            // 6. Notify booking room
            io.to(`booking-${bookingIdNum}`).emit('job-status-update', {
              bookingId: bookingIdNum,
              jobStatus: 'completed',
              bookingStatus: 'completed',
              message: rewardResult?.workerEarning
                ? `Job completed. Worker earned ₹${rewardResult.workerEarning}.`
                : 'Job completed successfully.',
              timestamp: new Date(),
            });

            // 7. Notify worker wallet credit
            if (rewardResult?.workerEarning && worker) {
              io.to(`user-${worker.userId}`).emit('wallet-credited', {
                amount: rewardResult.workerEarning,
                jobId: job.id,
                reason: 'job_completion',
                message: `₹${rewardResult.workerEarning} added to your wallet.`,
              });
            }

            // 8. Notify referrer
            if (rewardResult?.referralBonus) {
              io.to(`user-${rewardResult.referralBonus.referrerId}`)
                .emit('wallet-credited', {
                  amount: rewardResult.referralBonus.amount,
                  reason: 'referral',
                  message: `You earned ₹${rewardResult.referralBonus.amount} from a referral booking!`,
                });

              console.log(
                `🎁 Referral bonus ₹${rewardResult.referralBonus.amount} credited to user ${rewardResult.referralBonus.referrerId}`,
              );
            }

            break;
          case 'rejected':
            if (!['assigned', 'accepted'].includes(job.status)) {
              await t.rollback();
              return socket.emit('error', {
                message: `Cannot reject a job in '${job.status}' state`,
              });
            }
            newJobStatus = 'rejected';
            newBookingStatus = 'reassigning';
            jobUpdates = {
              notes: `Rejected by worker ${worker.id}: ${data.reason || 'no reason'}`,
            };
            message = 'Worker rejected the job. Reassigning...';
            reassignRequested = true;
            break;

          default:
            await t.rollback();
            return socket.emit('error', { message: `Unhandled status transition: ${status}` });
        }

        // ─── 4. Apply current-worker updates ───
        await job.update({ status: newJobStatus, ...jobUpdates }, { transaction: t });

        if (!reassignRequested) {
          await booking.update({ status: newBookingStatus }, { transaction: t });
        }

        // ─── 5. Commit ───
        await t.commit();
      } catch (error) {
        try { await t.rollback(); } catch (_) { }
        console.error('Job status change error:', error);
        return socket.emit('error', { message: 'Failed to update job status' });
      }

      // ─── 6. Handle rejection → reassignment (outside the tx) ───
      if (reassignRequested) {
        try {
          const result = await reassignJob(
            (await Job.findOne({ where: { bookingId: bookingIdNum } })).id,
            [rejectedWorkerId].filter(Boolean),
          );

          if (result.reassigned) {
            io.to(`user-${result.worker.userId}`).emit('new-job-assigned', {
              bookingId: bookingIdNum,
              jobId: result.job.id,
              jobData: result.job,
              message: 'A reassigned job is available for you.',
            });

            io.to(`booking-${bookingIdNum}`).emit('job-status-update', {
              bookingId: bookingIdNum,
              jobStatus: 'assigned',
              bookingStatus: 'assigned',
              message: 'A new worker has been assigned to your booking.',
              timestamp: new Date(),
            });

            console.log(`✅ Reassigned booking ${bookingIdNum} to worker ${result.worker.id}`);
          } else {
            const booking = await Booking.findByPk(bookingIdNum);
            if (booking) {
              await booking.update({
                status: 'rejected',
                cancellationReason: 'No available worker after rejection',
              });
            }

            io.to(`booking-${bookingIdNum}`).emit('job-status-update', {
              bookingId: bookingIdNum,
              jobStatus: 'rejected',
              bookingStatus: 'rejected',
              message: 'No workers available. Booking cancelled. Refund will be initiated.',
              timestamp: new Date(),
            });

            console.log(`⚠️ No worker to reassign booking ${bookingIdNum}. Cancelled.`);
          }
        } catch (err) {
          console.error('Reassignment failed:', err);
          socket.emit('error', { message: 'Failed to reassign job' });
        }
        return;
      }

      // ─── 7. Emit for all other transitions ───
      io.to(`booking-${bookingIdNum}`).emit('job-status-update', {
        bookingId: bookingIdNum,
        jobStatus: newJobStatus,
        bookingStatus: newBookingStatus,
        message,
        timestamp: new Date(),
      });
    });

    // ─── Chat message ──────────────────────────────────────

    socket.on('chat-message', async (data) => {
      try {
        const { bookingId, message, messageType = 'text', metadata = null } = data || {};

        // ─── 1. Validate input ───
        if (!bookingId || !message?.trim()) return;

        const trimmed = message.trim();
        if (trimmed.length > 2000) {
          return socket.emit('chat-error', { message: 'Message too long (max 2000 chars)' });
        }

        // ─── 2. Authorization ───
        const { allowed, booking } = await getBookingAccess(socket, bookingId);
        if (!allowed) {
          return socket.emit('chat-error', {
            bookingId,
            error: 'Access denied',
          });
        }

        // ─── 3. Persist to DB ───
        const chat = await ChatMessage.create({
          bookingId: Number(bookingId),
          senderId: socket.userId,
          senderType: socket.userRole,          // 'user' | 'worker' | 'admin'
          message: trimmed,
          messageType,
          metadata,
        });

        // ─── 4. Broadcast to the booking room ───
        const payload = {
          id: chat.id,
          bookingId: Number(bookingId),
          message: trimmed,
          messageType,
          metadata,
          senderId: socket.userId,
          senderType: socket.userRole,
          createdAt: chat.createdAt,
        };

        io.to(`booking-${bookingId}`).emit('chat-message', payload);

        // ─── 5. Push to offline recipient ───
        // The booking room only reaches connected sockets. If the other party
        // is offline, we must send a push notification.
        const recipientId = await getRecipientUserId(booking, socket);
        if (recipientId) {
          await sendOfflineNotification(recipientId, payload);
        }
      } catch (error) {
        console.error('chat-message error:', error);
        socket.emit('chat-error', { message: 'Failed to send message' });
      }
    });
    // ─── Disconnect ────────────────────────────────────────
    socket.on('disconnect', () => {
      console.log(`🔴 User ${userId} disconnected (${socket.id})`);
      activeUsers.delete(socket.id);

      const sockets = userSockets.get(userId);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) userSockets.delete(userId);
      }

      bookingRooms.forEach((users, bookingId) => {
        if (users.has(userId)) {
          users.delete(userId);
          if (users.size === 0) bookingRooms.delete(bookingId);
        }
      });
    });
  });

  // ─── External helpers ──────────────────────────────────────
  const emitToUser = (userId, event, data) => {
    const sockets = userSockets.get(userId);
    if (sockets && sockets.size > 0) {
      for (const socketId of sockets) {
        io.to(socketId).emit(event, data);
      }
    }
  };

  const emitToBooking = (bookingId, event, data) => {
    io.to(`booking-${bookingId}`).emit(event, data);
  };

  const notifyWorkerOfJob = async (workerId, bookingId, jobData) => {
    const worker = await Worker.findByPk(workerId, {
      include: [{ model: User }],
    });
    if (worker && worker.User) {
      emitToUser(worker.User.id, 'new-job-assigned', {
        bookingId,
        jobData,
        message: 'You have a new job assignment',
      });
    }
  };

  const notifyUserOfJobUpdate = (userId, bookingId, status) => {
    emitToUser(userId, 'job-status-updated', {
      bookingId,
      status,
      message: `Your booking #${bookingId} status changed to ${status}`,
    });
  };

  const sendTrainUpdate = (bookingId, update) => {
    emitToBooking(bookingId, 'train-update', update);
  };

  io.helpers = {
    emitToUser,
    emitToBooking,
    notifyWorkerOfJob,
    notifyUserOfJobUpdate,
    sendTrainUpdate,
  };

  return io;
};

module.exports = initSocket;