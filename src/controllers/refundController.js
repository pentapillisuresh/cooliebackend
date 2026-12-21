
const {
  sequelize,
  Payment,
  Booking,
  Refund,
  User,
} = require("../models");

const { Op, Transaction } = require("sequelize");

const {
  initiateRazorpayRefund,
} = require("../services/refundService");

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

const validAmount = (amount) => {
  const value = Number(amount);

  return (
    Number.isFinite(value) &&
    value > 0 &&
    Number.isSafeInteger(Math.round(value * 100))
  );
};

const getRefundableAmount = (payment) => {
  return (
    Number(payment.amount || 0) -
    Number(payment.refundedAmount || 0) -
    Number(payment.reservedRefundAmount || 0)
  );
};

const getPagination = (page, limit) => {
  const currentPage = Math.max(Number(page) || 1, 1);

  const pageLimit = Math.min(
    Math.max(Number(limit) || 10, 1),
    100
  );

  return {
    currentPage,
    pageLimit,
    offset: (currentPage - 1) * pageLimit,
  };
};

// --------------------------------------------------
// 1. CUSTOMER REQUEST REFUND
// --------------------------------------------------

exports.requestRefund = async (req, res, next) => {
  try {
    const { bookingId, amount, reason } = req.body;
    const userId = req.user.id;

    if (!bookingId || !validAmount(amount)) {
      return res.status(400).json({
        success: false,
        message: "Valid booking ID and refund amount are required",
      });
    }

    const refundAmount = Number(amount);

    if (!reason || !String(reason).trim()) {
      return res.status(400).json({
        success: false,
        message: "Refund reason is required",
      });
    }

    const refund = await sequelize.transaction(
      {
        isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED,
      },
      async (transaction) => {

        // Verify booking belongs to customer
        const booking = await Booking.findOne({
          where: {
            id: bookingId,
            userId,
          },
          transaction,
        });

        if (!booking) {
          throw new Error("Booking not found");
        }

        // Lock payment row to prevent concurrent over-refunds
        const payment = await Payment.findOne({
          where: {
            bookingId,
            userId,
            status: "SUCCESS",
          },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });

        if (!payment) {
          throw new Error("Successful payment not found");
        }

        const refundableAmount = getRefundableAmount(payment);

        if (refundAmount > refundableAmount + 0.000001) {
          throw new Error(
            "Refund amount exceeds refundable balance"
          );
        }

        // Reserve refund amount
        await payment.update(
          {
            reservedRefundAmount:
              Number(payment.reservedRefundAmount || 0) +
              refundAmount,
          },
          { transaction }
        );

        // Create refund request
        return await Refund.create(
          {
            paymentId: payment.id,
            bookingId: booking.id,
            userId,
            razorpayPaymentId: payment.razorpayPaymentId,
            amount: refundAmount,
            reason: String(reason).trim(),
            initiatedBy: "CUSTOMER",
            requestedBy: userId,
            requestStatus: "REQUESTED",
            refundStatus: "NOT_INITIATED",
            receipt: `rf_${require("crypto").randomUUID()}`,
          },
          { transaction }
        );
      }
    );

    return res.status(201).json({
      success: true,
      message: "Refund request submitted successfully",
      data: refund,
    });

  } catch (error) {
    console.error("Request refund error:", error);

    if (
      error.message.includes("not found") ||
      error.message.includes("exceeds refundable")
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    next(error);
  }
};

// --------------------------------------------------
// 2. CUSTOMER REFUND HISTORY
// --------------------------------------------------

exports.getMyRefunds = async (req, res, next) => {
  try {
    const { page, limit, status } = req.query;

    const pagination = getPagination(page, limit);

    const where = {
      userId: req.user.id,
    };

    if (status) {
      where.refundStatus = status;
    }

    const result = await Refund.findAndCountAll({
      where,

      include: [
        {
          model: Booking,
          as: "booking",
          attributes: [
            "id",
            "scheduledDate",
            "scheduledTime",
            "totalAmount",
            "status",
            "paymentStatus",
          ],
        },
        {
          model: Payment,
          as: "payment",
          attributes: [
            "id",
            "amount",
            "currency",
            "razorpayPaymentId",
            "refundedAmount",
          ],
        },
      ],

      order: [["createdAt", "DESC"]],
      limit: pagination.pageLimit,
      offset: pagination.offset,
      distinct: true,
    });

    return res.status(200).json({
      success: true,
      message: "Refund history fetched successfully",

      data: {
        totalItems: result.count,
        currentPage: pagination.currentPage,
        totalPages: Math.ceil(
          result.count / pagination.pageLimit
        ),
        items: result.rows,
      },
    });

  } catch (error) {
    console.error("Get refund history error:", error);
    next(error);
  }
};

// --------------------------------------------------
// 3. GET SINGLE REFUND STATUS
// --------------------------------------------------

exports.getRefundStatus = async (req, res, next) => {
  try {
    const { refundId } = req.params;

    const refund = await Refund.findByPk(refundId, {
      include: [
        {
          model: Booking,
          as: "booking",
          attributes: [
            "id",
            "scheduledDate",
            "scheduledTime",
            "totalAmount",
            "status",
            "paymentStatus",
          ],
        },
        {
          model: Payment,
          as: "payment",
          attributes: [
            "id",
            "amount",
            "currency",
            "razorpayPaymentId",
            "refundStatus",
            "refundedAmount",
          ],
        },
      ],
    });

    if (!refund) {
      return res.status(404).json({
        success: false,
        message: "Refund record not found",
      });
    }

    if (
      String(req.user.id) !== String(refund.userId) &&
      String(req.user.role).toLowerCase() !== "admin"
    ) {
      return res.status(403).json({
        success: false,
        message: "Access denied",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Refund status fetched successfully",
      data: refund,
    });

  } catch (error) {
    console.error("Get refund status error:", error);
    next(error);
  }
};

// --------------------------------------------------
// 4. ADMIN GET ALL REFUNDS
// --------------------------------------------------

exports.getAllRefunds = async (req, res, next) => {
  try {
    const {
      page,
      limit,
      status,
      requestStatus,
      bookingId,
      search,
    } = req.query;

    const pagination = getPagination(page, limit);

    const where = {};

    if (status) {
      where.refundStatus = status;
    }

    if (requestStatus) {
      where.requestStatus = requestStatus;
    }

    if (bookingId) {
      where.bookingId = bookingId;
    }

    const include = [
      {
        model: User,
        as: "user",
        attributes: [
          "id",
          "name",
          "mobile",
          "email",
        ],
        required: !!search,

        ...(search
          ? {
              where: {
                [Op.or]: [
                  {
                    name: {
                      [Op.like]: `%${search}%`,
                    },
                  },
                  {
                    mobile: {
                      [Op.like]: `%${search}%`,
                    },
                  },
                  {
                    email: {
                      [Op.like]: `%${search}%`,
                    },
                  },
                ],
              },
            }
          : {}),
      },

      {
        model: Booking,
        as: "booking",
        attributes: [
          "id",
          "scheduledDate",
          "scheduledTime",
          "totalAmount",
          "status",
          "paymentStatus",
        ],
      },

      {
        model: Payment,
        as: "payment",
        attributes: [
          "id",
          "amount",
          "currency",
          "razorpayPaymentId",
          "refundStatus",
          "refundedAmount",
        ],
      },
    ];

    const result = await Refund.findAndCountAll({
      where,
      include,
      order: [["createdAt", "DESC"]],
      limit: pagination.pageLimit,
      offset: pagination.offset,
      distinct: true,
    });

    return res.status(200).json({
      success: true,
      message: "All refunds fetched successfully",

      data: {
        totalItems: result.count,
        currentPage: pagination.currentPage,
        totalPages: Math.ceil(
          result.count / pagination.pageLimit
        ),
        items: result.rows,
      },
    });

  } catch (error) {
    console.error("Get all refunds error:", error);
    next(error);
  }
};

// --------------------------------------------------
// 5. ADMIN APPROVE REFUND
// --------------------------------------------------

exports.approveRefund = async (req, res, next) => {
  try {
    const { refundId } = req.params;

    // Initiate Razorpay refund through service.
    // The service must atomically claim the REQUESTED
    // refund before contacting Razorpay.

    const refund = await Refund.findByPk(refundId);

    if (!refund) {
      return res.status(404).json({
        success: false,
        message: "Refund request not found",
      });
    }

    if (
      refund.requestStatus !== "REQUESTED" ||
      refund.refundStatus !== "NOT_INITIATED"
    ) {
      return res.status(409).json({
        success: false,
        message: "Refund request already handled",
      });
    }

    const result = await initiateRazorpayRefund(
      refund,
      req.user.id
    );

    return res.status(200).json({
      success: true,
      message: "Refund submitted to Razorpay",
      data: result,
    });

  } catch (error) {
    console.error("Approve refund error:", error);

    next(error);
  }
};

// --------------------------------------------------
// 6. ADMIN REJECT REFUND
// --------------------------------------------------

exports.rejectRefund = async (req, res, next) => {
  try {
    const { refundId } = req.params;
    const { reason } = req.body;

    if (!reason || !String(reason).trim()) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason is required",
      });
    }

    await sequelize.transaction(async (transaction) => {

      const refund = await Refund.findByPk(refundId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!refund) {
        throw new Error("Refund request not found");
      }

      if (
        refund.requestStatus !== "REQUESTED" ||
        refund.refundStatus !== "NOT_INITIATED"
      ) {
        throw new Error("Refund request already handled");
      }

      const payment = await Payment.findByPk(
        refund.paymentId,
        {
          transaction,
          lock: transaction.LOCK.UPDATE,
        }
      );

      if (!payment) {
        throw new Error("Payment not found");
      }

      const reserved = Number(
        payment.reservedRefundAmount || 0
      );

      const refundAmount = Number(refund.amount);

      if (reserved + 0.000001 < refundAmount) {
        throw new Error(
          "Reserved refund balance is inconsistent"
        );
      }

      // Release reserved refund amount
      await payment.update(
        {
          reservedRefundAmount: reserved - refundAmount,
        },
        { transaction }
      );

      // Update refund request
      await refund.update(
        {
          requestStatus: "REJECTED",
          failureReason: String(reason).trim(),
        },
        { transaction }
      );
    });

    return res.status(200).json({
      success: true,
      message: "Refund request rejected successfully",
    });

  } catch (error) {
    console.error("Reject refund error:", error);

    if (
      error.message.includes("not found") ||
      error.message.includes("already handled") ||
      error.message.includes("inconsistent")
    ) {
      return res.status(409).json({
        success: false,
        message: error.message,
      });
    }

    next(error);
  }
};

// --------------------------------------------------
// 7. ADMIN DIRECT REFUND
// --------------------------------------------------

exports.adminDirectRefund = async (req, res, next) => {
  try {
    const {
      bookingId,
      amount,
      reason,
    } = req.body;

    if (!bookingId || !validAmount(amount)) {
      return res.status(400).json({
        success: false,
        message: "Valid booking ID and refund amount are required",
      });
    }

    const refundAmount = Number(amount);

    const refund = await sequelize.transaction(
      async (transaction) => {

        const booking = await Booking.findByPk(
          bookingId,
          { transaction }
        );

        if (!booking) {
          throw new Error("Booking not found");
        }

        const payment = await Payment.findOne({
          where: {
            bookingId,
            userId: booking.userId,
            status: "SUCCESS",
          },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });

        if (!payment) {
          throw new Error(
            "Successful payment not found"
          );
        }

        const refundableAmount =
          getRefundableAmount(payment);

        if (
          refundAmount > refundableAmount + 0.000001
        ) {
          throw new Error(
            "Refund amount exceeds refundable balance"
          );
        }

        await payment.update(
          {
            reservedRefundAmount:
              Number(payment.reservedRefundAmount || 0) +
              refundAmount,
          },
          { transaction }
        );

        return await Refund.create(
          {
            paymentId: payment.id,
            bookingId: booking.id,
            userId: booking.userId,
            razorpayPaymentId: payment.razorpayPaymentId,
            amount: refundAmount,
            reason: reason || "Admin initiated refund",
            initiatedBy: "ADMIN",
            requestedBy: req.user.id,
            requestStatus: "APPROVED",
            refundStatus: "NOT_INITIATED",
            receipt: `rf_${require("crypto").randomUUID()}`,
          },
          { transaction }
        );
      }
    );

    // Submit to Razorpay after DB transaction commits
    const gatewayResponse = await initiateRazorpayRefund(
      refund,
      req.user.id
    );

    return res.status(200).json({
      success: true,
      message: "Admin refund initiated successfully",
      data: gatewayResponse,
    });

  } catch (error) {
    console.error("Admin direct refund error:", error);

    if (
      error.message.includes("not found") ||
      error.message.includes("exceeds refundable")
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    next(error);
  }
};
