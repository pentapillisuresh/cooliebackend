const {
    sequelize,
    Payment,
    Booking,
    Refund,
    User,
  } = require('../models');
  const {
    initiateRazorpayRefund
  } = require("../services/refundService");

  const moneyToPaise = (amount) => {
    const value = Number(amount || 0);
  
    if (!Number.isFinite(value) || value < 0) {
      throw new Error('Invalid monetary value');
    }
  
    return Math.round(value * 100);
  };
  
  exports.requestRefund = async (req, res) => {
    try {
      const { bookingId, amount, reason } = req.body;
  
      // Get customer from authenticated token
      const userId = req.user.id;
  
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid refund amount"
        });
      }
  
      // Find customer's successful payment
      const payment = await Payment.findOne({
        bookingId,
        userId,
        paymentStatus: "SUCCESS"
      });
  
      if (!payment) {
        return res.status(404).json({
          success: false,
          message: "Payment not found"
        });
      }
  
      const refundableAmount =
        payment.amount -
        payment.refundedAmount -
        payment.reservedRefundAmount;
  
      if (amount > refundableAmount) {
        return res.status(400).json({
          success: false,
          message: "Refund amount exceeds refundable balance"
        });
      }
  
      // Atomic reservation prevents concurrent over-refunds
      const updatedPayment = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          $expr: {
            $gte: [
              {
                $subtract: [
                  "$amount",
                  {
                    $add: [
                      "$refundedAmount",
                      "$reservedRefundAmount"
                    ]
                  }
                ]
              },
              amount
            ]
          }
        },
        {
          $inc: {
            reservedRefundAmount: amount
          }
        },
        { new: true }
      );
  
      if (!updatedPayment) {
        return res.status(409).json({
          success: false,
          message: "Refund amount is no longer available"
        });
      }
  
      try {
        const refund = await Refund.create({
          paymentId: payment._id,
          bookingId,
          userId,
          razorpayPaymentId: payment.razorpayPaymentId,
          amount,
          reason,
          initiatedBy: "CUSTOMER",
          requestedBy: userId,
          requestStatus: "REQUESTED",
          refundStatus: "NOT_INITIATED",
          receipt: "rf_" + crypto.randomUUID()
        });
  
        return res.status(201).json({
          success: true,
          message: "Refund request submitted",
          data: refund
        });
  
      } catch (error) {
        await Payment.updateOne(
          { _id: payment._id },
          { $inc: { reservedRefundAmount: -amount } }
        );
  
        throw error;
      }
  
    } catch (error) {
      console.error("Refund request error:", error);
  
      return res.status(500).json({
        success: false,
        message: "Unable to submit refund request"
      });
    }
  };
  
  
exports.getMyRefunds = async (req, res, next) => {
    try {
      const {
        page = 1,
        limit = 10,
        status,
      } = req.query;
  
      const currentPage = Math.max(Number(page) || 1, 1);
      const pageLimit = Math.min(
        Math.max(Number(limit) || 10, 1),
        100
      );
  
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
            as: 'booking',
            attributes: [
              'id',
              'scheduledDate',
              'scheduledTime',
              'totalAmount',
              'status',
              'paymentStatus',
            ],
          },
          {
            model: Payment,
            as: 'payment',
            attributes: [
              'id',
              'amount',
              'currency',
              'razorpayPaymentId',
            ],
          },
        ],
        order: [['createdAt', 'DESC']],
        limit: pageLimit,
        offset: (currentPage - 1) * pageLimit,
      });
  
      return res.status(200).json({
        success: true,
        message: 'Refund history fetched successfully',
        data: {
          totalItems: result.count,
          currentPage,
          totalPages: Math.ceil(result.count / pageLimit),
          items: result.rows,
        },
      });
  
    } catch (error) {
      console.error('Get refund history error:', error);
      next(error);
    }
  };


exports.getRefundStatus = async (req, res, next) => {
    try {
      const { refundId } = req.params;
  
      const refund = await Refund.findByPk(refundId, {
        include: [
          {
            model: Booking,
            as: 'booking',
            attributes: [
              'id',
              'scheduledDate',
              'scheduledTime',
              'totalAmount',
              'status',
              'paymentStatus',
            ],
          },
          {
            model: Payment,
            as: 'payment',
            attributes: [
              'id',
              'amount',
              'currency',
              'razorpayPaymentId',
              'refundStatus',
              'refundedAmount',
            ],
          },
        ],
      });
  
      if (!refund) {
        return res.status(404).json({
          success: false,
          message: 'Refund record not found',
        });
      }
  
      // Customer can only access their own refund.
      if (
        req.user.role !== 'admin' &&
        Number(refund.userId) !== Number(req.user.id)
      ) {
        return res.status(403).json({
          success: false,
          message: 'Access denied',
        });
      }
  
      return res.status(200).json({
        success: true,
        message: 'Refund status fetched successfully',
        data: {
          id: refund.id,
          bookingId: refund.bookingId,
          amount: refund.amount,
          reason: refund.reason,
          initiatedBy: refund.initiatedBy,
          requestStatus: refund.requestStatus,
          refundStatus: refund.refundStatus,
          razorpayRefundId: refund.razorpayRefundId,
          failureReason: refund.failureReason,
          createdAt: refund.createdAt,
          processedAt: refund.processedAt,
          booking: refund.booking,
          payment: refund.payment,
        },
      });
  
    } catch (error) {
      console.error('Get refund status error:', error);
      next(error);
    }
  };
  
  
exports.getAllRefunds = async (req, res, next) => {
    try {
      const {
        page = 1,
        limit = 20,
        status,
        requestStatus,
        bookingId,
        search,
      } = req.query;
  
      const currentPage = Math.max(Number(page) || 1, 1);
  
      const pageLimit = Math.min(
        Math.max(Number(limit) || 20, 1),
        100
      );
  
      const where = {};
  
      if (status) {
        where.refundStatus = status;
      }
  
      if (requestStatus) {
        where.requestStatus = requestStatus;
      }
  
      if (bookingId) {
        where.bookingId = Number(bookingId);
      }
  
      const include = [
        {
          model: User,
          as: 'user',
          attributes: [
            'id',
            'name',
            'mobile',
            'email',
          ],
          required: !!search,
          ...(search
            ? {
                where: {
                  [Op.or]: [
                    { name: { [Op.like]: `%${search}%` } },
                    { mobile: { [Op.like]: `%${search}%` } },
                    { email: { [Op.like]: `%${search}%` } },
                  ],
                },
              }
            : {}),
        },
        {
          model: Booking,
          as: 'booking',
          attributes: [
            'id',
            'scheduledDate',
            'scheduledTime',
            'totalAmount',
            'status',
            'paymentStatus',
          ],
        },
        {
          model: Payment,
          as: 'payment',
          attributes: [
            'id',
            'amount',
            'currency',
            'razorpayPaymentId',
            'refundStatus',
            'refundedAmount',
          ],
        },
      ];
  
      const result = await Refund.findAndCountAll({
        where,
        include,
        order: [['createdAt', 'DESC']],
        limit: pageLimit,
        offset: (currentPage - 1) * pageLimit,
        distinct: true,
      });
  
      return res.status(200).json({
        success: true,
        message: 'All refunds fetched successfully',
        data: {
          totalItems: result.count,
          currentPage,
          totalPages: Math.ceil(result.count / pageLimit),
          items: result.rows,
        },
      });
  
    } catch (error) {
      console.error('Get all refunds error:', error);
      next(error);
    }
  };
  

exports.adminDirectRefund = async (req, res, next) => {
    try {
      const {
        bookingId,
        amount,
        reason,
      } = req.body;
  
      if (!bookingId || !amount) {
        return res.status(400).json({
          success: false,
          message: 'Booking ID and refund amount are required',
        });
      }
  
      const refundAmount = Number(amount);
  
      if (
        !Number.isFinite(refundAmount) ||
        refundAmount <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid refund amount',
        });
      }
  
      // Find booking
      const booking = await Booking.findByPk(bookingId);
  
      if (!booking) {
        return res.status(404).json({
          success: false,
          message: 'Booking not found',
        });
      }
  
      // Find successful Razorpay payment
      const payment = await Payment.findOne({
        where: {
          bookingId,
          userId: booking.userId,
          status: {
            [Op.in]: ['paid', 'success'],
          },
          razorpayPaymentId: {
            [Op.ne]: null,
          },
        },
        order: [['createdAt', 'DESC']],
      });
  
      if (!payment) {
        return res.status(404).json({
          success: false,
          message: 'Successful Razorpay payment not found',
        });
      }
  
      // Reserve refund amount and create refund record
      const refund = await createRefundRequest({
        payment,
        bookingId: booking.id,
        userId: booking.userId,
        amount: refundAmount,
        reason: reason || 'Admin initiated refund',
        initiatedBy: 'admin',
        requestStatus: 'approved',
      });
  
      // Submit refund to Razorpay
      const gatewayResponse = await submitRefundToRazorpay(
        refund.id,
        req.user.id
      );
  
      return res.status(200).json({
        success: true,
        message: 'Admin refund initiated successfully',
        data: {
          refundId: refund.id,
          bookingId: booking.id,
          amount: refund.amount,
          razorpayRefundId: gatewayResponse.id,
          refundStatus: gatewayResponse.status,
        },
      });
  
    } catch (error) {
      console.error('Admin direct refund error:', error);
  
      if (
        error.message.includes('Insufficient') ||
        error.message.includes('Invalid') ||
        error.message.includes('not eligible')
      ) {
        return res.status(400).json({
          success: false,
          message: error.message,
        });
      }
  
      next(error);
    }
  };
  
  exports.approveRefund = async (req, res) => {
    try {
      const { refundId } = req.params;
  
      const refund = await Refund.findById(refundId);
  
      if (!refund) {
        return res.status(404).json({
          success: false,
          message: "Refund request not found"
        });
      }
  
      if (refund.requestStatus !== "REQUESTED") {
        return res.status(409).json({
          success: false,
          message: "Refund request already handled"
        });
      }
  
      const result = await initiateRazorpayRefund(
        refund,
        req.user.id
      );
  
      return res.status(200).json({
        success: true,
        message: "Refund submitted",
        data: result
      });
  
    } catch (error) {
      console.error(error);
  
      return res.status(409).json({
        success: false,
        message: error.message
      });
    }
  };

  exports.rejectRefund = async (req, res) => {
    try {
      const refund = await Refund.findOneAndUpdate(
        {
          _id: req.params.refundId,
          requestStatus: "REQUESTED",
          refundStatus: "NOT_INITIATED"
        },
        {
          $set: {
            requestStatus: "REJECTED",
            failureReason: req.body.reason
          }
        },
        { new: true }
      );
  
      if (!refund) {
        return res.status(409).json({
          success: false,
          message: "Request already handled"
        });
      }
  
      await Payment.update(
        { _id: refund.paymentId },
        {
          $inc: {
            reservedRefundAmount: -refund.amount
          }
        }
      );
  
      res.json({
        success: true,
        message: "Refund request rejected"
      });
  
    } catch (error) {
      res.status(500).json({
        success: false,
        message: "Unable to reject refund"
      });
    }
  };
  
exports.refreshRefundStatus = async (req, res, next) => {
    try {
      const { refundId } = req.params;
  
      const refund = await Refund.findByPk(refundId);
  
      if (!refund) {
        return res.status(404).json({
          success: false,
          message: 'Refund not found',
        });
      }
  
      if (
        req.user.role !== 'admin' &&
        refund.userId !== req.user.id
      ) {
        return res.status(403).json({
          success: false,
          message: 'Access denied',
        });
      }
  
      if (!refund.razorpayRefundId) {
        return res.status(200).json({
          success: true,
          data: refund,
        });
      }
  
      // Fetch latest status directly from Razorpay
      const gatewayRefund = await razorpay.refunds.fetch(
        refund.razorpayRefundId
      );
  
      if (gatewayRefund.status === 'processed') {
        await settleRefund(refund.id, 'processed');
      } else if (gatewayRefund.status === 'failed') {
        await settleRefund(refund.id, 'failed');
      }
  
      const updatedRefund = await Refund.findByPk(refund.id);
  
      return res.status(200).json({
        success: true,
        message: 'Refund status fetched successfully',
        data: updatedRefund,
      });
  
    } catch (error) {
      console.error('Refund status error:', error);
      next(error);
    }
  };
  