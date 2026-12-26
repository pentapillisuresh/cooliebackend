const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Job = sequelize.define('Job', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  bookingId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Bookings',
      key: 'id',
    },
    onDelete: 'CASCADE',
  },
  workerId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Workers',
      key: 'id',
    },
  },
  // Status specific to worker's progress
  status: {
    type: DataTypes.ENUM( 
      'pending', 
      'assigned',        // just created
      'accepted',
      'on-the-way',      // worker assigned
      'arrived',
      'in-progress',    // worker started
      'completed',      // work done
      'cancelled',
      'rejected',
      'dispute',
      'reassigning',
      'postponed'
    ),
    defaultValue: 'pending',
  },
  assignedAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
  startedAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  completedAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // For confirmation OTP (mutual confirmation)
  confirmationOtp: {
    type: DataTypes.STRING(6),
    allowNull: true,
  },
  completionOtp: {
    type: DataTypes.STRING(6),
    allowNull: true,
  },
  otpExpiry: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  // Worker's latitude/longitude during job (for tracking)
  workerLatitude: {
    type: DataTypes.DOUBLE,
    allowNull: true,
  },
  workerLongitude: {
    type: DataTypes.DOUBLE,
    allowNull: true,
  },
  userLatitude: {
    type: DataTypes.DOUBLE,
    allowNull: true,
  },
  userLongitude: {
    type: DataTypes.DOUBLE,
    allowNull: true,
  },
  // Before/after photos (stored as JSON array of URLs)
  beforePhotos: {
    type: DataTypes.JSON,
    allowNull: true,
  },
  afterPhotos: {
    type: DataTypes.JSON,
    allowNull: true,
  },
  // Additional notes
  notes: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  reason: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  workerEarning: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    comment: '85% of service amount — credited to worker',
  },
  platformFee: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    comment: '15% platform commission',
  },
  referralBonusPaid: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    comment: 'True if this job triggered a referral bonus payout',
  },
  // Rating given by user (after completion)
  rating: {
    type: DataTypes.FLOAT,
    allowNull: true,
    validate: { min: 0, max: 5 },
  },
  feedback: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
}, {
  timestamps: true,
  paranoid: true,
});

module.exports = Job;