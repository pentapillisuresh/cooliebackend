const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const chatController = require('../controllers/chatController');

router.get('/:bookingId/messages', auth, chatController.getMessages);
router.post('/:bookingId/read',     auth, chatController.markAsRead);

module.exports = router;