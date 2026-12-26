const express = require('express');
const router = express.Router();
const jobController = require('../controllers/jobController');
const { auth, isAdmin } = require('../middleware/auth');;
const { uploadMultiple } = require('../middleware/upload');
const {
  confirmOTPValidator,
  completeJobValidator,
  idParamValidator,
  
} = require('../utils/validators');

router.use(auth);

router.put('/:id/cancel', idParamValidator, jobController.cancelJob);
router.get('/:id/byworker', idParamValidator, jobController.getJobById);
// ─── User routes ──────────────────────────────────────────────────
router.put('/:id/arrive', idParamValidator, jobController.arriveAtLocation);
router.put('/:id/generateCompleteOTP', idParamValidator, jobController.generateCompleteOTP);
router.put('/:id/generateConfirmationOTP', idParamValidator, jobController.generateConfirmationOTP);
router.put('/:id/complete', idParamValidator, completeJobValidator, jobController.completeJob);
router.put('/:id/rating', idParamValidator, jobController.updateJobRating);

// ─── Worker routes ──────────────────────────────────────────────────
router.get('/my', jobController.getMyJobs);
router.get('/:id/history', idParamValidator, jobController.getJobHistory);
router.put('/:id/accept', idParamValidator, jobController.acceptJob);
router.put('/:id/on-the-way', idParamValidator, jobController.onTheWayJob);
router.post('/:id/confirm-otp', idParamValidator, confirmOTPValidator, jobController.confirmOTP);
router.post('/:id/photos', idParamValidator, uploadMultiple('photos', 5), jobController.uploadJobPhotos);
router.put('/:id/location', idParamValidator, jobController.updateLocation);
router.post('/:id/reject', auth, jobController.rejectJob);
router.post('/:id/dispute', auth, jobController.disputeJob);
// ─── Admin only ──────────────────────────────────────────────────────
router.get('/', isAdmin, jobController.getAllJobs);
router.put('/:id/reassign', isAdmin, idParamValidator, jobController.reassignJob);
 
module.exports = router;