const express = require('express');
const router = express.Router();
const earningsController = require('../controllers/earningsController');
const { auth, isAdmin } = require('../middleware/auth');;
const { idParamValidator, validate } = require('../utils/validators');

router.use(auth);

// routes/workerRoutes.js
router.get('/earnings/summary', isWorker, earningsController.getEarningsSummary);
router.get('/earnings/history', isWorker, earningsController.getEarningsHistory);
router.get('/earnings/transactions', isWorker, earningsController.getTransactions);
router.get('/earnings/wallet', isWorker, earningsController.getWalletBalance);

// Admin
router.get('/admin/:workerId/earnings-summary', auth, isAdmin, earningsController.getWorkerEarningsSummary);

module.exports = router;