const express = require('express');
const router = express.Router();
const {auth} = require('../middleware/auth');
const chatController = require('../controllers/chatController');

// GET  /api/chats/:bookingId/messages  → history
// POST /api/chats/:bookingId/messages  → send (REST fallback)
// POST /api/chats/:bookingId/read      → mark all as read
router.get('/:bookingId/messages', auth, chatController.getMessages);
router.post('/:bookingId/messages', auth, chatController.postMessage);
router.post('/:bookingId/read',     auth, chatController.markAsRead);

module.exports = router;