
const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const PaymentBooking = sequelize.define('PaymentBooking', {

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

  allocatedAmount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },

  refundedAmount: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0.00,
  },

}, {
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['paymentId', 'bookingId'],
    },
  ],
});

module.exports = PaymentBooking;
