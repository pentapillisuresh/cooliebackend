const { Worker, Job, Payment, Booking, WithdrawalRequest } = require('../models');
const { getPagination } = require('../utils/helpers');
const { JOB_STATUS, PAYMENT_STATUS } = require('../utils/constants');
const { Op, fn, col } = require('sequelize');
const { getWorkerBalance } = require('./withdrawalController');

// ─── Period helpers ─────────────────────────────────────────────
const startOfDay = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

const startOfWeek = (d = new Date()) => {
  const x = new Date(d);
  const day = x.getDay(); // 0=Sun
  const diff = (day + 6) % 7;
  x.setDate(x.getDate() - diff);
  x.setHours(0, 0, 0, 0);
  return x;
};

const startOfMonth = (d = new Date()) => {
  const x = new Date(d);
  x.setDate(1);
  x.setHours(0, 0, 0, 0);
  return x;
};

// ═══════════════════════════════════════════════════════════════
// GET /api/workers/earnings/summary
// ═══════════════════════════════════════════════════════════════
exports.getEarningsSummary = async (req, res, next) => {
  try {
    const worker = await Worker.findOne({ where: { userId: req.user.id } });
    if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

    // 1. All completed jobs for this worker
    const jobs = await Job.findAll({
      where: { workerId: worker.id, status: JOB_STATUS.COMPLETED },
      attributes: [
        'id', 'bookingId', 'workerEarning', 'platformFee',
        'completedAt', 'updatedAt', 'createdAt', 'referralBonusPaid',
      ],
      order: [['completedAt', 'DESC']],
    });

    // 2. Total non-cancelled jobs
    const totalJobs = await Job.count({
      where: { workerId: worker.id, status: { [Op.ne]: JOB_STATUS.CANCELLED } },
    });

    // 3. Batch-fetch payment status for all bookings
    const bookingIds = jobs.map((j) => j.bookingId).filter(Boolean);
    const payments = bookingIds.length
      ? await Payment.findAll({
        where: {
          bookingId: { [Op.in]: bookingIds },
          status: { [Op.in]: [PAYMENT_STATUS.PAID, 'success'] },
        },
        attributes: ['bookingId', 'status'],
      })
      : [];

    const paidBookingIds = new Set(payments.map((p) => p.bookingId));

    // 4. Time boundaries
    const now = new Date();
    const dayStart = startOfDay(now);
    const weekStart = startOfWeek(now);
    const monthStart = startOfMonth(now);

    const emptyBucket = () => ({
      totalEarned: 0,
      pendingPayment: 0,
      completedJobs: 0,
    });

    const buckets = {
      day: emptyBucket(),
      week: emptyBucket(),
      month: emptyBucket(),
      allTime: emptyBucket(),
    };

    // 5. Bucket loop — uses Job.workerEarning (85%), NOT Booking.totalAmount
    for (const job of jobs) {
      const completedAt = job.completedAt || job.updatedAt || job.createdAt;
      // ✅ Use the Job's commission field, not Booking.totalAmount
      const amount = parseFloat(job.workerEarning) || 0;
      const isPaid = paidBookingIds.has(job.bookingId);

      const apply = (b) => {
        b.completedJobs += 1;
        if (isPaid) b.totalEarned += amount;
        else b.pendingPayment += amount;
      };

      apply(buckets.allTime);
      if (completedAt >= monthStart) apply(buckets.month);
      if (completedAt >= weekStart) apply(buckets.week);
      if (completedAt >= dayStart) apply(buckets.day);
    }

    // 6. Round
    const round = (n) => Math.round(n * 100) / 100;
    for (const k of Object.keys(buckets)) {
      buckets[k].totalEarned = round(buckets[k].totalEarned);
      buckets[k].pendingPayment = round(buckets[k].pendingPayment);
    }

    // 7. Withdrawals (completed)
    const withdrawals = await WithdrawalRequest.findAll({
      where: { userId: req.user.id, status: 'completed' },
      attributes: ['amount', 'processedAt'],
    });

    const totalWithdrawAmount = withdrawals.reduce(
      (sum, w) => sum + (parseFloat(w.amount) || 0),
      0,
    );

    // 8. Wallet balance — from Worker.wallet column
    const walletBalance = parseFloat(worker.wallet) || 0;

    // 9. Total platform fee (for reference / admin)
    const totalPlatformFee = round(
      jobs.reduce((sum, j) => sum + (parseFloat(j.platformFee) || 0), 0),
    );
    const { wallet, pendingHolds, available } = await getWorkerBalance(worker.id);
    res.status(200).json({
      success: true,
      data: {
        periods: buckets,
        totalJobs,
        walletBalance: wallet,           // raw Worker.wallet
        pendingWithdraw: pendingHolds,   // held for pending requests
        availableBalance: available,     // wallet − holds
        // ✅ from Worker.wallet
        totalWithdrawAmount: round(totalWithdrawAmount),
        totalPlatformFee,                       // optional
        // Flat fields for backward compatibility
        totalEarned: buckets.allTime.totalEarned,
        pendingPayment: buckets.allTime.pendingPayment,
        completedJobs: buckets.allTime.completedJobs,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/workers/earnings/history
// ═══════════════════════════════════════════════════════════════
exports.getEarningsHistory = async (req, res, next) => {
  try {
    const { page, limit, fromDate, toDate } = req.query;
    const { offset, limit: lim } = getPagination(page, limit);

    const worker = await Worker.findOne({ where: { userId: req.user.id } });
    if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

    const where = {
      workerId: worker.id,
      status: JOB_STATUS.COMPLETED,
    };

    if (fromDate && toDate) {
      where.completedAt = { [Op.between]: [new Date(fromDate), new Date(toDate)] };
    } else if (fromDate) {
      where.completedAt = { [Op.gte]: new Date(fromDate) };
    } else if (toDate) {
      where.completedAt = { [Op.lte]: new Date(toDate) };
    }

    const data = await Job.findAndCountAll({
      where,
      include: [
        {
          model: Booking,
          attributes: ['id', 'servicePrice', 'totalAmount', 'scheduledDate', 'scheduledTime'],
          include: [
            { model: Payment, attributes: ['id', 'status', 'amount', 'paidAt'] },
          ],
        },
      ],
      order: [['completedAt', 'DESC']],
      offset,
      limit: lim,
    });

    const items = data.rows.map((job) => {
      const payment = job.Booking?.Payment;
      return {
        jobId: job.id,
        bookingId: job.bookingId,
        workerEarning: parseFloat(job.workerEarning) || 0,       // ✅ 85%
        platformFee: parseFloat(job.platformFee) || 0,           // ✅ 15%
        servicePrice: parseFloat(job.Booking?.servicePrice) || 0,
        totalAmount: parseFloat(job.Booking?.totalAmount) || 0,  // what customer paid
        completedAt: job.completedAt,
        paymentStatus: payment ? payment.status : 'pending',
        paymentId: payment ? payment.id : null,
        paidAt: payment?.paidAt || null,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        totalItems: data.count,
        items,
        totalPages: Math.ceil(data.count / lim),
        currentPage: parseInt(page) || 1,
        itemsPerPage: lim,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/workers/earnings/transactions
// ─── Combined ledger: job earnings + withdrawals ───────────────
// ═══════════════════════════════════════════════════════════════
exports.getTransactions = async (req, res, next) => {
  try {
    const worker = await Worker.findOne({ where: { userId: req.user.id } });
    if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

    // Completed jobs → credit
    const jobs = await Job.findAll({
      where: { workerId: worker.id, status: JOB_STATUS.COMPLETED },
      attributes: ['id', 'bookingId', 'workerEarning', 'completedAt'],
      include: [{ model: Booking, attributes: ['id', 'servicePrice'] }],
      order: [['completedAt', 'DESC']],
      limit: 50,
    });

    // Withdrawals → debit
    const withdrawals = await WithdrawalRequest.findAll({
      where: {
        userId: req.user.id,
        status: { [Op.in]: ['pending', 'approved', 'completed'] },
      },
      attributes: ['id', 'amount', 'status', 'processedAt', 'createdAt'],
      order: [['createdAt', 'DESC']],
      limit: 50,
    });

    const credits = jobs.map((j) => ({
      type: 'credit',
      amount: parseFloat(j.workerEarning) || 0,
      description: `Job #${j.id} — ${j.Booking?.servicePrice ? `₹${j.Booking.servicePrice}` : 'Service'} (85%)`,
      jobId: j.id,
      bookingId: j.bookingId,
      at: j.completedAt,
    }));

    const debits = withdrawals.map((w) => ({
      type: 'debit',
      amount: parseFloat(w.amount) || 0,
      description: `Withdrawal — ${w.status}`,
      withdrawalId: w.id,
      at: w.processedAt || w.createdAt,
    }));

    // Merge and sort by date DESC
    const transactions = [...credits, ...debits].sort(
      (a, b) => new Date(b.at) - new Date(a.at),
    );

    res.status(200).json({
      success: true,
      data: {
        walletBalance: parseFloat(worker.wallet) || 0,
        transactions: transactions.slice(0, 50),
      },
    });
  } catch (error) {
    next(error);
  }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/workers/earnings/wallet
// ─── Simple wallet balance for the worker app ──────────────────
// ═══════════════════════════════════════════════════════════════
exports.getWalletBalance = async (req, res, next) => {
  try {
    const worker = await Worker.findOne({
      where: { userId: req.user.id },
      attributes: ['id', 'wallet'],
    });
    if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

    const walletBalance = parseFloat(worker.wallet) || 0;

    // Total withdrawals
    const withdrawals = await WithdrawalRequest.findAll({
      where: { userId: req.user.id, status: 'completed' },
      attributes: ['amount'],
    });
    const totalWithdrawn = withdrawals.reduce(
      (sum, w) => sum + (parseFloat(w.amount) || 0),
      0,
    );

    // Pending withdrawals (hold)
    const pendingWithdrawals = await WithdrawalRequest.findAll({
      where: { userId: req.user.id, status: 'pending' },
      attributes: ['amount'],
    });
    const pendingWithdraw = pendingWithdrawals.reduce(
      (sum, w) => sum + (parseFloat(w.amount) || 0),
      0,
    );

    res.status(200).json({
      success: true,
      data: {
        walletBalance,
        totalWithdrawn: Math.round(totalWithdrawn * 100) / 100,
        pendingWithdraw: Math.round(pendingWithdraw * 100) / 100,
        availableBalance: Math.max(0, walletBalance - pendingWithdraw),
        currency: 'INR',
      },
    });
  } catch (error) {
    next(error);
  }
};

// ═══════════════════════════════════════════════════════════════
// Admin: get any worker's earnings summary
// ═══════════════════════════════════════════════════════════════
exports.getWorkerEarningsSummary = async (req, res, next) => {
  try {
    const { workerId } = req.params;
    const worker = await Worker.findByPk(workerId);
    if (!worker) return res.status(404).json({ error: 'Worker not found' });

    const jobs = await Job.findAll({
      where: { workerId: worker.id, status: JOB_STATUS.COMPLETED },
      attributes: ['id', 'bookingId', 'workerEarning', 'platformFee', 'completedAt'],
      include: [{ model: Booking, attributes: ['id', 'servicePrice', 'totalAmount'] }],
    });

    const totalEarned = jobs.reduce(
      (sum, j) => sum + (parseFloat(j.workerEarning) || 0),
      0,
    );
    const totalPlatformFee = jobs.reduce(
      (sum, j) => sum + (parseFloat(j.platformFee) || 0),
      0,
    );

    // Paid vs pending: check payments
    const bookingIds = jobs.map((j) => j.bookingId).filter(Boolean);
    const paidBookingIds = new Set(
      bookingIds.length
        ? (
          await Payment.findAll({
            where: {
              bookingId: { [Op.in]: bookingIds },
              status: { [Op.in]: [PAYMENT_STATUS.PAID, 'success'] },
            },
            attributes: ['bookingId'],
          })
        ).map((p) => p.bookingId)
        : [],
    );

    let paidEarnings = 0;
    let pendingPayment = 0;
    for (const j of jobs) {
      const amt = parseFloat(j.workerEarning) || 0;
      if (paidBookingIds.has(j.bookingId)) paidEarnings += amt;
      else pendingPayment += amt;
    }

    const totalJobs = await Job.count({
      where: { workerId: worker.id, status: { [Op.ne]: JOB_STATUS.CANCELLED } },
    });

    const withdrawals = await WithdrawalRequest.findAll({
      where: { userId: worker.userId, status: 'completed' },
      attributes: ['amount'],
    });
    const totalWithdrawn = withdrawals.reduce(
      (sum, w) => sum + (parseFloat(w.amount) || 0),
      0,
    );

    const round = (n) => Math.round(n * 100) / 100;

    res.status(200).json({
      success: true,
      data: {
        totalEarned: round(paidEarnings),
        pendingPayment: round(pendingPayment),
        completedJobs: jobs.length,
        totalJobs,
        totalPlatformFee: round(totalPlatformFee),
        totalWithdrawn: round(totalWithdrawn),
        walletBalance: parseFloat(worker.wallet) || 0,
        worker: {
          id: worker.id,
          profession: worker.profession,
          name: (await worker.getUser())?.name || 'Unknown',
        },
      },
    });
  } catch (error) {
    next(error);
  }
};