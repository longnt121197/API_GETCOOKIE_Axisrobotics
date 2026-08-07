import assert from "node:assert/strict";
import test from "node:test";

process.env.AXIS_GAS_IMPORT_ONLY = "1";
const {
  buildPlan,
  buildSourceIndices,
  buildWalletMap,
  canonicalEthAmount,
  formatWeiAsEth,
  parseEthAmountToWei,
  validateConfirmSummaryText,
} = await import("../scripts/send-base-gas-batch.mjs");

test("converts the configured ETH amount without floating point math", () => {
  assert.equal(parseEthAmountToWei("0.00007"), 70_000_000_000_000n);
  assert.equal(formatWeiAsEth(70_000_000_000_000n * 190n), "0.0133");
  assert.equal(canonicalEthAmount("0.0000700"), "0.00007");
});

test("builds source indices 11, 21, ..., 191", () => {
  assert.deepEqual(
    buildSourceIndices({ sourceEnd: 191, sourceIndex: 0, sourceStart: 11, sourceStep: 10 }),
    Array.from({ length: 19 }, (_unused, index) => 11 + index * 10),
  );
});

test("maps a source profile to ten independent Excel recipients", () => {
  const rows = Array.from({ length: 20 }, (_unused, index) => {
    const profileNumber = index + 1;
    return [
      `P-20250214-${String(profileNumber).padStart(4, "0")}`,
      `0x${profileNumber.toString(16).padStart(40, "0")}`,
    ];
  });
  const walletMap = buildWalletMap(rows);
  const plan = buildPlan({
    groupSize: 10,
    sourceEnd: 11,
    sourceIndex: 11,
    sourceStart: 11,
    sourceStep: 10,
    targetLimit: 0,
    targetProfile: 0,
  }, walletMap);

  assert.equal(plan.length, 1);
  assert.equal(plan[0].sourceIndex, 11);
  assert.deepEqual(plan[0].targets.map((target) => target.profileNumber), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

test("requires Base, exact recipient and exact amount on final OKX screen", () => {
  const address = "0x422b2575179591529eB1d26Fb263985352A12651";
  assert.doesNotThrow(() => validateConfirmSummaryText(
    `Confirm Send\n-0.00007 ETH\nNetwork Base\nFrom 0xcAAb\nTo 0x422b2575179591529eB1d26Fb263985\n352A12651`,
    address,
    "0.00007",
  ));
  assert.throws(
    () => validateConfirmSummaryText(`Confirm Send\n-0.00007 ETH\nNetwork Ethereum\nTo ${address}`, address, "0.00007"),
    /Base network confirmation missing/u,
  );
});
