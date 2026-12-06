const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const JobRejection = sequelize.define('JobRejection', {
  id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
  jobId: { type: DataTypes.INTEGER, allowNull: false },
  workerId: { type: DataTypes.INTEGER, allowNull: false },
  reason: { type: DataTypes.TEXT, allowNull: true },
  rejectedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
}, {
  timestamps: true,
  indexes: [
    { fields: ['jobId'] },
    { fields: ['workerId'] },
  ],
});

module.exports = JobRejection;