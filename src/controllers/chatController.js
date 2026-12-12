const { ChatMessage, Booking, Job, Worker, User } = require('../models');
const { Op } = require('sequelize');
const { getIo } = require('../socket'); // if you export io

// ─── GET /api/chats/:bookingId/messages ───
exports.getMessages = async (req, res, next) => {
  try {
    const { bookingId } = req.params;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 50);
    const offset = (page - 1) * limit;

    // ─── Authorization ───
    const booking = await Booking.findByPk(bookingId, { include: [{ model: Job }] });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    let allowed = req.user.role === 'admin' || booking.userId === req.user.id;
    if (!allowed) {
      const worker = await Worker.findOne({ where: { userId: req.user.id } });
      if (worker && booking.Job?.workerId === worker.id) allowed = true;
    }
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    // ─── Fetch messages ───
    const { count, rows } = await ChatMessage.findAndCountAll({
      where: { bookingId: Number(bookingId) },
      include: [{ model: User, as: 'Sender', attributes: ['id', 'name'] }],
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    return res.json({
      success: true,
      data: {
        totalItems: count,
        items: rows.reverse(),   // oldest first for display
        totalPages: Math.ceil(count / limit),
        currentPage: page,
        itemsPerPage: limit,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ─── POST /api/chats/:bookingId/messages ───
exports.postMessage = async (req, res, next) => {
  try {
    const { bookingId } = req.params;
    const { message } = req.body;

    if (!message?.trim()) return res.status(400).json({ error: 'Message required' });
    if (message.length > 2000) return res.status(400).json({ error: 'Message too long' });

    // ─── Authorization ───
    const booking = await Booking.findByPk(bookingId, { include: [{ model: Job }] });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    let allowed = req.user.role === 'admin' || booking.userId === req.user.id;
    if (!allowed) {
      const worker = await Worker.findOne({ where: { userId: req.user.id } });
      if (worker && booking.Job?.workerId === worker.id) allowed = true;
    }
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    // ─── Persist ───
    const chat = await ChatMessage.create({
      bookingId: Number(bookingId),
      senderId: req.user.id,
      senderType: req.user.role === 'admin' ? 'admin'
        : req.user.role === 'worker' ? 'worker'
        : 'user',
      message: message.trim(),
    });

    const payload = {
      id: chat.id,
      bookingId: Number(bookingId),
      message: chat.message,
      senderId: chat.senderId,
      senderType: chat.senderType,
      createdAt: chat.createdAt,
    };

    // ─── Broadcast to the booking room ───
    const io = getIo?.() || global.io;
    if (io) {
      io.to(`booking-${bookingId}`).emit('chat-message', payload);
    }

    return res.status(201).json({ success: true, data: payload });
  } catch (err) {
    next(err);
  }
};

// ─── POST /api/chats/:bookingId/read ───
exports.markAsRead = async (req, res, next) => {
  try {
    const { bookingId } = req.params;

    const [updated] = await ChatMessage.update(
      { readAt: new Date() },
      {
        where: {
          bookingId: Number(bookingId),
          senderId: { [Op.ne]: req.user.id },   // not my own messages
          readAt: null,
        },
      },
    );

    return res.json({ success: true, updated });
  } catch (err) {
    next(err);
  }
};