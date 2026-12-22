const express = require('express');
const router = express.Router();
const earningsController = require('../controllers/earningsController');
const { auth, isAdmin } = require('../middleware/auth');;
const { idParamValidator, validate } = require('../utils/validators');

router.use(auth);

// routes/workerRoutes.js
router.get('/summary', earningsController.getEarningsSummary);
router.get('/history', earningsController.getEarningsHistory);
router.get('/transactions', earningsController.getTransactions);
router.get('/wallet', earningsController.getWalletBalance);

// Admin
router.get('/admin/:workerId/earnings-summary', auth, isAdmin, earningsController.getWorkerEarningsSummary);

module.exports = router;