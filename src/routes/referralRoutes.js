const express = require('express');
const router = express.Router();
const { createReferral,getMyReferrals } = require('../controllers/referralController');
const { auth } = require('../middleware/auth');

router.post('/track', createReferral);
router.get('/',auth, getMyReferrals);
module.exports = router;