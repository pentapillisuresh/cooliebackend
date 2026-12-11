const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const User = sequelize.define('User', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  mobile: {
    type: DataTypes.STRING(15),
    allowNull: false,
    unique: false,
  },
  name: {
    type: DataTypes.STRING(100),
    allowNull: false,
  },
  email: {
    type: DataTypes.STRING(100),
    allowNull: true,
    unique: false,
  },
  password: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  role: {
    type: DataTypes.ENUM('user', 'worker', 'admin','employee'),
    defaultValue: 'user',
  },
  permissions: {
    type: DataTypes.JSON,
    defaultValue: {
      ticket: true,
      promotion: true,
      payment: true,
      booking: true,
      category: true,
      service: true,
      verification: true,
    }
  },
  isVerified: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  isActive: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
    allowNull: false,
  },
  wallet: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0.00,
    allowNull: false,
    comment: 'Referral bonus + promotional credit balance',
  },
  otp: {
    type: DataTypes.STRING(6),
    allowNull: true,
  },
  otpExpiry: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  profileImage: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  fcmToken: {
    type: DataTypes.STRING(255),
    allowNull: true,
    unique: false,
  },
  deviceType: {
    type: DataTypes.ENUM('ios', 'android', 'web'),
    allowNull: true,
  },
  // Additional fields as needed
  deletionOtp: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  deletionOtpExpiresAt: {
    type: DataTypes.DATE,
    allowNull: true,
  }
});

module.exports = User;