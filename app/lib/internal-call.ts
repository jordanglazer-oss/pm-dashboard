/**
 * A token that proves a request was built INSIDE this server process (the
 * page's drop box handing a file to the email intake handler). Random per
 * process, never sent to a browser and never stored, so nothing outside the
 * server can present it.
 */
import { randomBytes } from "node:crypto";

export const INTERNAL_CALL_HEADER = "x-dashboard-internal";
export const INTERNAL_CALL_TOKEN = randomBytes(32).toString("hex");
