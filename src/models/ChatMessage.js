const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const ChatMessage = sequelize.define('ChatMessage', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
  },
  bookingId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'Bookings', key: 'id' },
    onDelete: 'CASCADE',
  },
  senderId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'Users', key: 'id' },
    onDelete: 'CASCADE',
  },
  senderType: {
    type: DataTypes.ENUM('user', 'worker', 'admin', 'system'),
    allowNull: false,
  },
  message: {
    type: DataTypes.TEXT,
    allowNull: false,
    validate: { len: [1, 2000] },  // max 2000 chars
  },
  readAt: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'When the recipient read this message',
  },
  messageType: {
    type: DataTypes.ENUM('text', 'image', 'location', 'system'),
    defaultValue: 'text',
  },
  metadata: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Extra data — e.g., { imageUrl } or { lat, lng }',
  },
}, {
  timestamps: true,
  indexes: [
    { fields: ['bookingId', 'createdAt'] },
    { fields: ['senderId'] },
  ],
});

module.exports = ChatMessage;