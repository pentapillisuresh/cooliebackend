
const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Refund = sequelize.define('Refund', {

  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },

  paymentId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Payments', 
      key: 'id',
    },
  },

  bookingId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Bookings',
      key: 'id',
    },
  },

  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Users',
      key: 'id',
    },
  },

  razorpayPaymentId: {
    type: DataTypes.STRING(50),
    allowNull: false,
  },

  razorpayRefundId: {
    type: DataTypes.STRING(50),
    allowNull: true,
    unique: false,
  },

  amount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },

  reason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },

  initiatedBy: {
    type: DataTypes.ENUM('customer', 'admin'),
    allowNull: false,
  },

  requestedBy: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },

  approvedBy: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },

  requestStatus: {
    type: DataTypes.ENUM(
      'requested',
      'approved',
      'rejected',
      'submitted'
    ),
    defaultValue: 'requested',
  },

  refundStatus: {
    type: DataTypes.ENUM(
      'not_initiated',
      'processing',
      'processed',
      'failed',
      'submission_unknown'
    ),
    defaultValue: 'not_initiated',
  },

  receipt: {
    type: DataTypes.STRING(100),
    allowNull: false,
    unique: false,
  },

  failureReason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },

  processedAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },

}, {
  timestamps: true,
  indexes: [
    { fields: ['paymentId'] },
    { fields: ['bookingId'] },
    { fields: ['userId'] },
    { fields: ['refundStatus'] },
    { fields: ['requestStatus'] },
  ],
});

module.exports = Refund;
