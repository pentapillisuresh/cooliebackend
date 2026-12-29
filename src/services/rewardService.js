// services/rewardService.js
const { Job, Booking, Worker, User, Referral, sequelize, Service } = require('../models');
const { Op } = require('sequelize');
const { PAYMENT_CONFIG } = require('../utils/constants');

/**
 * Called when a job is completed successfully.
 *
 * 1. Credits the worker's wallet with 85% of the service amount.
 * 2. Checks if this is the customer's FIRST completed booking.
 *    If yes and a pending referral exists, credits the referrer's wallet.
 *
 * Both operations happen in the same transaction — either both succeed
 * or neither does.
 */

const completeJobWithRewards = async (jobId) => {
    const t = await sequelize.transaction();

    try {
        // 1. Load job + booking + worker
        const job = await Job.findByPk(jobId, {
            include: [
                {
                    model: Booking,
                    include: [{ model: Service }],
                },
                { model: Worker },
            ],
            transaction: t,
            lock: t.LOCK.UPDATE,
        });

        if (!job) {
            throw new Error(`Job ${jobId} not found`);
        }

        if (!job.Booking) {
            throw new Error(`Job ${jobId} has no booking`);
        }

        if (job.status === 'completed') {
            await t.rollback();
            return { alreadyCompleted: true };
        }

        const { Booking: booking, Worker: worker } = job;

        if (!worker) {
            throw new Error(`Job ${jobId} has no worker`);
        }

        // 2. Calculate worker commission
        const commissionBase = parseFloat(booking.servicePrice) || 0;

        const workerEarning = +(
            commissionBase * PAYMENT_CONFIG.WORKER_COMMISSION_RATE
        ).toFixed(2);

        const platformFee = +(
            commissionBase * PAYMENT_CONFIG.PLATFORM_FEE_RATE
        ).toFixed(2);

        // 3. Credit worker wallet
        await Worker.increment(
            { wallet: workerEarning },
            {
                where: { id: worker.id },
                transaction: t,
            },
        );

        // 4. Increment worker completed jobs count
        await Worker.increment(
            { totalJobs: 1 },
            {
                where: { id: worker.id },
                transaction: t,
            },
        );

        // 5. Mark job completed
        await job.update(
            {
                status: 'completed',
                completedAt: new Date(),
                workerEarning,
                platformFee,
                completionOtp: null,
            },
            { transaction: t },
        );

        // 6. Mark booking completed
        await booking.update(
            { status: 'completed' },
            { transaction: t },
        );

        // 7. Check customer's first completed booking
        const completedCount = await Booking.count({
            where: {
                userId: booking.userId,
                status: 'completed',
                id: { [Op.ne]: booking.id },
            },
            transaction: t,
        });

        let referralBonus = null;

        if (completedCount === 0) {
            const referral = await Referral.findOne({
                where: {
                    referredId: booking.userId,
                    status: 'pending',
                },
                transaction: t,
                lock: t.LOCK.UPDATE,
            });

            if (referral) {
                const bonusAmount =
                    parseFloat(referral.rewardAmount) ||
                    PAYMENT_CONFIG.REFERRAL_BONUS_AMOUNT;

                // Credit referrer's wallet
                await User.increment(
                    { wallet: bonusAmount },
                    {
                        where: { id: referral.referrerId },
                        transaction: t,
                    },
                );

                // Mark referral completed
                await referral.update(
                    {
                        status: 'completed',
                        completedAt: new Date(),
                    },
                    { transaction: t },
                );

                // Mark referral bonus paid
                await job.update(
                    { referralBonusPaid: true },
                    { transaction: t },
                );

                referralBonus = {
                    referrerId: referral.referrerId,
                    amount: bonusAmount,
                };
            }
        }

        // 8. Commit transaction
        await t.commit();

        console.log(`✅ Job #${jobId} completed`);
        console.log(`   → Worker #${worker.id} earned ₹${workerEarning}`);
        console.log(`   → Worker totalJobs incremented`);

        if (referralBonus) {
            console.log(
                `   → Referrer #${referralBonus.referrerId} earned ₹${referralBonus.amount}`,
            );
        }

        return {
            alreadyCompleted: false,
            workerEarning,
            platformFee,
            referralBonus,
        };

    } catch (err) {
        if (!t.finished) {
            await t.rollback();
        }

        console.error(
            `❌ completeJobWithRewards(${jobId}) failed:`,
            err,
        );

        throw err;
    }
};

module.exports = { completeJobWithRewards };