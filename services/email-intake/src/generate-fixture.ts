// One-off: print the delivery for fixtures/superintendent.eml, to write or
// refresh fixtures/delivery.json after a deliberate contract change.
//   npx tsx src/generate-fixture.ts > fixtures/delivery.json
import { readFileSync } from "node:fs";
import PostalMime from "postal-mime";
import { buildDelivery } from "./payload.ts";

const raw = readFileSync(new URL("../fixtures/superintendent.eml", import.meta.url), "utf8");
const parsed = await PostalMime.parse(raw);
const delivery = buildDelivery(
  {
    from: "supt@lincolnhs.example",
    to: "agenda+lhs.0123456789abcdef0123456789abcdef@in.boarddrive.example",
  },
  parsed,
  "cf-unused"
);
console.log(JSON.stringify(delivery, null, 2));
