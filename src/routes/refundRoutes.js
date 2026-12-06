const express = require('express');
const router = express.Router();

const refundController = require('../controllers/refundController');

const { auth, isAdmin } = require('../middleware/auth');

// Customer
router.post('/request', auth, refundController.requestRefund);

router.get('/history', auth, refundController.getMyRefunds);

router.get('/:refundId', auth, refundController.getRefundStatus);

router.get('/:refundId/refresh', auth, refundController.refreshRefundStatus);
// Admin
router.get('/admin/all', auth, isAdmin, refundController.getAllRefunds);

router.post('/admin/direct', auth, isAdmin, refundController.adminDirectRefund);

router.post('/admin/:refundId/approve', auth, isAdmin, refundController.approveRefund);

router.post('/admin/:refundId/reject', auth, isAdmin, refundController.rejectRefund);

module.exports = router;