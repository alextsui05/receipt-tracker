import { ulid } from "ulid";

/** Text ids for app rows (ULIDs sort by creation time). */
export const newId = () => ulid();
