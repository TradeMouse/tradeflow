import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVendorPricingLookupQuery,
  buildVendorPricingLookupUrl
} from "../apps/mobile/src/jobs/vendor-pricing.js";

test("buildVendorPricingLookupQuery keeps the search focused on the item and trade", () => {
  assert.equal(
    buildVendorPricingLookupQuery({
      tradeType: "Plumbing",
      lineItemDescription: "  Water heater element  "
    }),
    "Water heater element Plumbing supplier pricing"
  );
});

test("buildVendorPricingLookupQuery falls back to generic supplier pricing when details are missing", () => {
  assert.equal(buildVendorPricingLookupQuery(), "supplier pricing");
});

test("buildVendorPricingLookupUrl encodes the search query for a browser lookup", () => {
  assert.equal(
    buildVendorPricingLookupUrl({
      tradeType: "HVAC",
      lineItemDescription: "A-coil"
    }),
    "https://www.google.com/search?q=A-coil%20HVAC%20supplier%20pricing"
  );
});
