import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

/** A gift card's bill changes only through the card (cancelling it cancels the bill), so the two can't disagree. */
export async function assertNotGiftCardBill(saleId: string): Promise<void> {
    try {
        const { rows } = await pool.query(`SELECT 1 FROM gift_cards WHERE sale_id = $1`, [saleId]);
        if (rows.length) {
            throw new AppError(400, "This is a gift card bill. Cancel the card under Offers > Gift Cards.", "GIFT_CARD_BILL");
        }
    } catch (err: any) {
        // Before the gift card migrations are run there are no such bills.
        if (err?.code !== "42P01" && err?.code !== "42703") throw err;
    }
}
