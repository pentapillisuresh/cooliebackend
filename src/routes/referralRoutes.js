const express = require('express');
const router = express.Router();
const { createReferral,getMyReferrals } = require('../controllers/referralController');

router.post('/track', createReferral);
router.get('/', getMyReferrals);
module.exports = router;