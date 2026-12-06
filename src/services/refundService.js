
const razorpay = require("../config/razorpay");
const Refund = require("../models/Refund");

async function initiateRazorpayRefund(refund, adminId) {

  // Prevent repeated initiation
  const claimed = await Refund.findOneAndUpdate(
    {
      _id: refund._id,
      requestStatus: "REQUESTED",
      refundStatus: "NOT_INITIATED"
    },
    {
      $set: {
        requestStatus: "APPROVED",
        approvedBy: adminId,
        refundStatus: "SUBMISSION_UNKNOWN"
      }
    },
    { new: true }
  );

  if (!claimed) {
    throw new Error("Refund already approved or initiated");
  }

  try {
    const response = await razorpay.payments.refund(
      claimed.razorpayPaymentId,
      {
        amount: claimed.amount,
        speed: "normal",
        receipt: claimed.receipt,
        notes: {
          internalRefundId: claimed._id.toString(),
          reason: claimed.reason || "Customer refund"
        }
      }
    );

    claimed.razorpayRefundId = response.id;

    claimed.refundStatus =
      response.status === "processed"
        ? "PROCESSED"
        : response.status === "failed"
          ? "FAILED"
          : "PROCESSING";

    await claimed.save();

    return claimed;

  } catch (error) {

    // Do not release the reserved money automatically.
    // The request may have reached Razorpay even if
    // our server did not receive its response.

    console.error("Razorpay refund submission error:", error);

    await Refund.updateOne(
      { _id: claimed._id },
      {
        $set: {
          refundStatus: "SUBMISSION_UNKNOWN",
          failureReason: "Gateway outcome requires reconciliation"
        }
      }
    );

    throw new Error("Refund submission requires reconciliation");
  }
}

module.exports = { initiateRazorpayRefund };
