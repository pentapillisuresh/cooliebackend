const { ChatMessage, User, Booking, Job, Worker } = require('../models');
const { Op } = require('sequelize');

// ─── GET /api/chat/:bookingId/messages ───
// Load history (paginated, newest last)
exports.getMessages = async (req, res, next) => {
  try {
    const { bookingId } = req.params;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 50);
    const offset = (page - 1) * limit;

    // Authorization: only booking participants
    const booking = await Booking.findByPk(bookingId, { include: [{ model: Job }] });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });

    let allowed = false;
    if (req.user.role === 'admin') allowed = true;
    else if (booking.userId === req.user.id) allowed = true;
    else {
      const worker = await Worker.findOne({ where: { userId: req.user.id } });
      if (worker && booking.Job?.workerId === worker.id) allowed = true;
    }
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const { count, rows } = await ChatMessage.findAndCountAll({
      where: { bookingId },
      include: [{ model: User, as: 'Sender', attributes: ['id', 'name'] }],
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    res.json({
      success: true,
      data: {
        totalItems: count,
        items: rows.reverse(),   // oldest first in the payload
        totalPages: Math.ceil(count / limit),
        currentPage: page,
      },
    });
  } catch (err) {
    next(err);
  }
};

// ─── POST /api/chat/:bookingId/read ───
// Mark messages as read (called when the user opens the chat)
exports.markAsRead = async (req, res, next) => {
  try {
    const { bookingId } = req.params;

    // Only mark messages sent by the OTHER party as read
    const result = await ChatMessage.update(
      { readAt: new Date() },
      {
        where: {
          bookingId: Number(bookingId),
          senderId: { [Op.ne]: req.user.id },   // not sent by me
          readAt: null,
        },
      },
    );

    res.json({ success: true, updated: result[0] });
  } catch (err) {
    next(err);
  }
};