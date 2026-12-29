const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Referral = sequelize.define('Referral', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  referrerId: { type: DataTypes.INTEGER, allowNull: false }, // User A (sharer)
  referredId: { type: DataTypes.INTEGER, allowNull: false, unique: false }, // User B (new user)
  status: { type: DataTypes.ENUM('pending', 'completed', 'cancelled'), defaultValue: 'pending' },
  completedAt: {type: DataTypes.DATE,allowNull: true},
  rewardAmount: { type: DataTypes.DECIMAL(10, 2), defaultValue: 100.00 },
},{
  tableName: 'referrals',
  timestamps: true
});

module.exports = Referral;