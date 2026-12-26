// controllers/withdrawalController.js
const { Op, fn, col } = require('sequelize');
const { Worker, WithdrawalRequest, User, sequelize } = require('../models');
// ═══════════════════════════════════════════════════════════════
// Balance helper
//
//   wallet       = Worker.wallet  (debited only on approval)
//   pendingHolds = SUM of pending request amounts
//   available    = wallet − pendingHolds
// ═══════════════════════════════════════════════════════════════
exports.getWorkerBalance  = async (workerId) => {
    const worker = await Worker.findByPk(workerId, {
        attributes: ['id', 'wallet'],
    });
    if (!worker) return { wallet: 0, pendingHolds: 0, available: 0 };

    const wallet = parseFloat(worker.wallet) || 0;

    const pendingTotal = await WithdrawalRequest.findOne({
        attributes: [[fn('SUM', col('amount')), 'total']],
        where: { workerId, status: 'pending' },
        raw: true,
    });
    const pendingHolds = parseFloat(pendingTotal?.total) || 0;

    return {
        wallet,
        pendingHolds,
        available: Math.max(0, wallet - pendingHolds),
    };
};

// ═══════════════════════════════════════════════════════════════
// GET /api/withdrawals/admin/all  (admin)
//   Query: page, limit, status, from, to, search
// ═══════════════════════════════════════════════════════════════

exports.getAllWithdrawals = async (req, res, next) => {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, parseInt(req.query.limit, 10) || 10);
      const offset = (page - 1) * limit;
  
      const { status, from, to, search } = req.query;
  
      const where = {};
  
      if (status) {
        where.status = status;
      }
  
      if (from || to) {
        where.createdAt = {};
  
        if (from) {
          where.createdAt[Op.gte] = new Date(`${from}T00:00:00.000Z`);
        }
  
        if (to) {
          where.createdAt[Op.lte] = new Date(`${to}T23:59:59.999Z`);
        }
      }
  
      // User name / mobile / email search
      const userWhere = {};
  
      if (search) {
        userWhere[Op.or] = [
          { name: { [Op.like]: `%${search}%` } },
          { mobile: { [Op.like]: `%${search}%` } },
          { email: { [Op.like]: `%${search}%` } },
        ];
      }
  
      const { count, rows } = await WithdrawalRequest.findAndCountAll({
        where,
  
        include: [
          {
            model: User,
            as: 'User', // Must match association alias
            attributes: ['id', 'name', 'mobile', 'email'],
            ...(search
              ? { where: userWhere, required: true }
              : { required: false }),
          },
          {
            model: Worker,
            as: 'Worker', // Must match association alias
            attributes: ['id', 'wallet'],
            required: false,
          },
        ],
  
        order: [['createdAt', 'DESC']],
        limit,
        offset,
        distinct: true,
      });
  
      return res.json({
        success: true,
        data: {
          totalItems: count,
          items: rows,
          totalPages: Math.ceil(count / limit),
          currentPage: page,
          itemsPerPage: limit,
        },
      });
  
    } catch (err) {
      next(err);
    }
  };
  
// ═══════════════════════════════════════════════════════════════
// POST /api/withdrawals
// ═══════════════════════════════════════════════════════════════
exports.createWithdrawal = async (req, res, next) => {
    try {
        const {
            amount, bankAccountName, bankAccountNumber, bankIfsc, upiId, notes,
        } = req.body;

        const worker = await Worker.findOne({ where: { userId: req.user.id } });
        if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

        const amt = parseFloat(amount);
        if (!Number.isFinite(amt) || amt < 100) {
            return res.status(400).json({ error: 'Minimum withdrawal amount is ₹100' });
        }

        // Check against available balance (wallet − pending holds)
        const { wallet, pendingHolds, available } = await this.getWorkerBalance(worker.id);
        if (amt > available) {
            return res.status(400).json({
                error: 'Insufficient available balance',
                available,
                wallet,
                pendingHolds,
            });
        }

        // Block a second pending request
        const existingPending = await WithdrawalRequest.findOne({
            where: { workerId: worker.id, status: 'pending' },
        });
        if (existingPending) {
            return res.status(409).json({
                error: 'You already have a pending withdrawal request',
                requestId: existingPending.id,
            });
        }

        if (!upiId && !(bankAccountNumber && bankIfsc && bankAccountName)) {
            return res.status(400).json({
                error: 'Provide UPI ID or full bank account details',
            });
        }

        // ─── Create the request — wallet is NOT debited yet ───
        const request = await WithdrawalRequest.create({
            workerId: worker.id,
            userId: req.user.id,
            amount: amt,
            currency: 'INR',
            bankAccountName: bankAccountName || null,
            bankAccountNumber: bankAccountNumber || null,
            bankIfsc: bankIfsc || null,
            upiId: upiId || null,
            notes: notes || null,
            status: 'pending',
        });

        return res.status(201).json({
            success: true,
            data: {
                request,
                balance: {
                    wallet,
                    pendingHolds: pendingHolds + amt,
                    available: available - amt,
                },
            },
        });
    } catch (err) {
        next(err);
    }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/withdrawals
// ═══════════════════════════════════════════════════════════════
exports.listWithdrawals = async (req, res, next) => {
    try {
        const worker = await Worker.findOne({ where: { userId: req.user.id } });
        if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, parseInt(req.query.limit, 10) || 10);
        const offset = (page - 1) * limit;

        const { count, rows } = await WithdrawalRequest.findAndCountAll({
            where: { workerId: worker.id },
            order: [['createdAt', 'DESC']],
            limit,
            offset,
        });

        return res.json({
            success: true,
            data: {
                totalItems: count,
                items: rows,
                totalPages: Math.ceil(count / limit),
                currentPage: page,
                itemsPerPage: limit,
            },
        });
    } catch (err) {
        next(err);
    }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/withdrawals/balance
// ═══════════════════════════════════════════════════════════════
exports.getBalance = async (req, res, next) => {
    try {
        const worker = await Worker.findOne({ where: { userId: req.user.id } });
        if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

        const { wallet, pendingHolds, available } = await this.getWorkerBalance(worker.id);

        return res.json({
            success: true,
            data: {
                walletBalance: wallet,
                pendingWithdraw: pendingHolds,
                availableBalance: available,
                currency: 'INR',
            },
        });
    } catch (err) {
        next(err);
    }
};

// ═══════════════════════════════════════════════════════════════
// GET /api/withdrawals/:id
// ═══════════════════════════════════════════════════════════════
exports.getWithdrawal = async (req, res, next) => {
    try {
        const worker = await Worker.findOne({ where: { userId: req.user.id } });
        if (!worker) return res.status(404).json({ error: 'Worker profile not found' });

        const request = await WithdrawalRequest.findOne({
            where: { id: req.params.id, workerId: worker.id },
        });
        if (!request) return res.status(404).json({ error: 'Withdrawal not found' });

        return res.json({ success: true, data: request });
    } catch (err) {
        next(err);
    }
};

// ═══════════════════════════════════════════════════════════════
// PATCH /api/withdrawals/:id  (admin)
//
// State machine:
//   pending → approved    (debit Worker.wallet here)
//   pending → rejected    (wallet unchanged; pending hold released)
//   approved → completed  (no wallet change — already debited)
//   approved → rejected   (debit reversed — credit back to wallet)
// ═══════════════════════════════════════════════════════════════
exports.updateWithdrawalStatus = async (req, res, next) => {
    const t = await sequelize.transaction();

    try {
        const { status, transactionRef, rejectionReason } = req.body;

        if (!['approved', 'rejected', 'completed'].includes(status)) {
            await t.rollback();
            return res.status(400).json({ error: 'Invalid status' });
        }

        const request = await WithdrawalRequest.findByPk(req.params.id, {
            transaction: t,
            lock: t.LOCK.UPDATE,
        });
        if (!request) {
            await t.rollback();
            return res.status(404).json({ error: 'Not found' });
        }

        if (request.status === 'completed' || request.status === 'rejected') {
            await t.rollback();
            return res.status(409).json({ error: 'Already finalized' });
        }

        const worker = await Worker.findByPk(request.workerId, {
            transaction: t,
            lock: t.LOCK.UPDATE,
        });
        if (!worker) {
            await t.rollback();
            return res.status(404).json({ error: 'Worker not found' });
        }

        const amount = parseFloat(request.amount) || 0;
        const currentWallet = parseFloat(worker.wallet) || 0;

        // ─── Wallet side-effects per transition ───

        if (status === 'approved' && request.status === 'pending') {
            // pending → approved  ⇒ DEBIT the wallet
            if (amount > currentWallet) {
                await t.rollback();
                return res.status(400).json({
                    error: 'Worker wallet balance is insufficient',
                    wallet: currentWallet,
                    amount,
                });
            }
            await worker.update(
                { wallet: +(currentWallet - amount).toFixed(2) },
                { transaction: t },
            );
        }

        if (status === 'rejected' && request.status === 'approved') {
            // approved → rejected ⇒ REFUND (credit back)
            await worker.update(
                { wallet: +(currentWallet + amount).toFixed(2) },
                { transaction: t },
            );
        }

        if (status === 'rejected' && request.status === 'pending') {
            // pending → rejected ⇒ nothing to do. Hold just vanishes.
        }

        if (status === 'completed') {
            // approved → completed  ⇒ no wallet change (already debited)
            // pending → completed   ⇒ not allowed; must approve first
            if (request.status === 'pending') {
                await t.rollback();
                return res.status(400).json({
                    error: 'Withdrawal must be approved before marking as completed',
                });
            }
        }

        // ─── Update the request record ───
        await request.update(
            {
                status,
                transactionRef: transactionRef || request.transactionRef,
                rejectionReason: rejectionReason || request.rejectionReason,
                processedAt: new Date(),
                processedBy: req.user?.id || null,
            },
            { transaction: t },
        );

        await t.commit();

        return res.json({ success: true, data: request });
    } catch (err) {
        await t.rollback();
        next(err);
    }
};