import { endpoint } from "@helper/contracts";
import { deploymentId } from "./database.ts";
import { manageDevice } from "./devices.ts";

async function main() {
  const [action, argument, ...extra] = process.argv.slice(2);
  if (!["pair", "rotate", "revoke"].includes(action) || !argument?.trim() || argument.length > 80 || extra.length) {
    throw new Error("Invalid command");
  }
  const id = await deploymentId();
  const details = await manageDevice(id, action, argument);
  console.log(JSON.stringify({ endpoint, deploymentId: id, ...details }));
}

main().catch(() => {
  console.error("Проверьте запуск локального сервера и команду pair <название>, rotate <deviceId> или revoke <deviceId>.");
  process.exitCode = 1;
});
