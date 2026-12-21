
const express = require("express");
const router = express.Router();

const refundController = require("../controllers/refundController");

const {
  auth,
  isAdmin,
} = require("../middleware/auth");

// ----------------------------------
// CUSTOMER ROUTES
// ----------------------------------

// Request refund
router.post(
  "/request",
  auth,
  refundController.requestRefund
);

// Customer refund history
router.get(
  "/history",
  auth,
  refundController.getMyRefunds
);

// Single refund details
router.get(
  "/:refundId",
  auth,
  refundController.getRefundStatus
);

// ----------------------------------
// ADMIN ROUTES
// ----------------------------------

// Get all refunds
router.get(
  "/admin/all",
  auth,
  isAdmin,
  refundController.getAllRefunds
);

// Admin direct refund
router.post(
  "/admin/direct",
  auth,
  isAdmin,
  refundController.adminDirectRefund
);

// Approve refund
router.post(
  "/admin/:refundId/approve",
  auth,
  isAdmin,
  refundController.approveRefund
);

// Reject refund
router.post(
  "/admin/:refundId/reject",
  auth,
  isAdmin,
  refundController.rejectRefund
);

module.exports = router;
