export enum OnlineContributionsStatus {
  PROCESSED = "PROCESSED",
  PENDING_VERIFICATION = "PENDING_VERIFICATION",
  REJECTED = "REJECTED",
  /**
   * The provider confirmed that the money it had received was returned to the
   * payer. Only the banking refund flow sets this state.
   */
  REFUNDED = "REFUNDED",
}
