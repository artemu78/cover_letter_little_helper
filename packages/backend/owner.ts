import { endpoint } from "@helper/contracts";
import { deploymentId, owner } from "./database.ts";
import { manageDevice } from "./devices.ts";
import { maintain } from "./retention.ts";

async function main() {
  const [action, argument, ...extra] = process.argv.slice(2);
  if (action === "maintain" && argument === undefined) return maintain();
  if (!argument?.trim() || argument.length > 80 || extra.length) {
    throw new Error("Invalid command");
  }
  if (action !== "pair" && action !== "rotate" && action !== "revoke") throw new Error("Invalid command");
  const id = await deploymentId();
  if (owner && process.env.HELPER_EXPECTED_ID && process.env.HELPER_EXPECTED_ID !== id) {
    throw new Error("Wrong deployment");
  }
  const details = await manageDevice(id, action === "pair" ? { action, label: argument } : { action, deviceId: argument });
  console.log(JSON.stringify({ endpoint: owner ? process.env.HELPER_ENDPOINT : endpoint, owner, deploymentId: id, ...details }));
}

try {
  await main();
} catch {
  console.error("Проверьте настройки развёртывания и команду pair <название>, rotate <deviceId> или revoke <deviceId>.");
  process.exitCode = 1;
}
