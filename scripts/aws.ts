import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAwsEndpoint, isOwner } from "../packages/contracts/health.ts";
import { warningTitle, warningText } from "../packages/contracts/aws-warning.ts";

const { AWS_PROFILE: profile, AWS_REGION: region, HELPER_ACCOUNT: account,
  HELPER_STACK: stack, HELPER_BUCKET: bucket } = process.env;
const [command, action, argument, ...extra] = process.argv.slice(2);
const deploying = command === "deploy";
if (!profile || !region || !/^[a-z]{2}-[a-z]+-\d$/.test(region) || !isOwner(account) ||
    !stack || !/^[a-zA-Z][a-zA-Z0-9-]{0,80}$/.test(stack) ||
    (deploying && (!bucket || !["create", "update"].includes(action) || argument)) ||
    (!deploying && (command !== "device" || !["pair", "rotate", "revoke"].includes(action) || !argument)) || extra.length) {
  throw new Error("Укажите AWS_PROFILE, AWS_REGION, HELPER_ACCOUNT, HELPER_STACK и команду. Для развёртывания нужны HELPER_BUCKET и create или update.");
}

const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, AWS_PROFILE: profile, AWS_REGION: region,
  AWS_DEFAULT_REGION: region, AWS_EC2_METADATA_DISABLED: "true", AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "true",
  AWS_PAGER: "", SAM_CLI_TELEMETRY: "0",
};

function run(binary: string, args: string[], capture = false) {
  return execFileSync(binary, args, {
    env, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8",
  });
}

function aws(...args: string[]) {
  return JSON.parse(run("aws", [...args, "--profile", profile!, "--region", region!, "--output", "json"], true) || "null");
}

function outputs() {
  const { Stacks: [current] } = aws("cloudformation", "describe-stacks", "--stack-name", stack!);
  const values = Object.fromEntries(current.Outputs.map((o: { OutputKey: string; OutputValue: string }) =>
    [o.OutputKey, o.OutputValue]));
  const origin = values.Endpoint?.replace(/\/$/, "");
  if (values.Owner !== account || !isAwsEndpoint(origin) || !origin.endsWith(".lambda-url." + region + ".on.aws") ||
      !values.Table || current.StackName !== stack) throw new Error("Проверьте параметры стека.");
  return { origin, table: values.Table };
}

async function approve(prompt: string) {
  if (!process.stdin.isTTY) throw new Error("Требуется интерактивный терминал.");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(warningTitle, warningText);
    const answer = await terminal.question(prompt + "\nВведите «Понимаю, подключиться к AWS» или «Отмена»\n");
    return answer === "Понимаю, подключиться к AWS";
  } finally {
    terminal.close();
  }
}

async function deploy() {
  const build = ".aws-sam/personal";
  const packaged = build + "/packaged.yaml";
  const location = aws("s3api", "get-bucket-location", "--bucket", bucket!, "--expected-bucket-owner", account!).LocationConstraint;
  const bucketRegion = location === "EU" ? "eu-west-1" : (location ?? "us-east-1");
  if (bucketRegion !== region) throw new Error("Проверьте регион S3.");
  run("sam", ["package", "--template-file", build + "/template.yaml", "--s3-bucket", bucket!,
    "--s3-prefix", stack!, "--output-template-file", packaged]);
  const name = "helper-" + randomUUID();
  const { Id } = aws("cloudformation", "create-change-set", "--stack-name", stack!, "--change-set-name", name,
    "--change-set-type", action.toUpperCase(), "--capabilities", "CAPABILITY_IAM",
    "--template-body", "file://" + packaged);
  if (!Id.startsWith("arn:aws:cloudformation:" + region + ":" + account + ":changeSet/" + name + "/")) {
    throw new Error("Проверьте аккаунт и регион набора изменений.");
  }
  const change = ["--change-set-name", Id];
  aws("cloudformation", "wait", "change-set-create-complete", ...change);
  const preview = aws("cloudformation", "describe-change-set", ...change);
  console.log("Аккаунт", account, "Регион", region, "Стек", stack, "Набор изменений", Id);
  console.table(preview.Changes.map(({ ResourceChange: r }: { ResourceChange: Record<string, string> }) =>
    ({ action: r.Action, resource: r.LogicalResourceId, type: r.ResourceType, replacement: r.Replacement })));
  if (preview.Changes.some(({ ResourceChange: r }: { ResourceChange: Record<string, string> }) =>
    r.LogicalResourceId === "Records" && (r.Action === "Remove" || ["True", "Conditional"].includes(r.Replacement)))) {
    throw new Error("Изменения затрагивают сохранность таблицы. Проверьте набор вручную.");
  }
  if (!await approve("Выполнить этот набор изменений?")) return;
  aws("cloudformation", "execute-change-set", ...change);
  aws("cloudformation", "wait", "stack-" + action + "-complete", "--stack-name", stack!);
  console.log("Адрес сервера", outputs().origin);
}

async function main() {
  if (deploying) {
    run("sam", ["validate", "--lint", "--template-file", "infra/aws.yaml"]);
    run("npm", ["test"]);
    run("sam", ["build", "--template-file", "infra/aws.yaml", "--build-dir", ".aws-sam/personal"]);
  }
  if (deploying) {
    console.log("Профиль", profile, "Аккаунт", account, "Регион", region, "Стек", stack);
    console.log("S3", bucket, "Префикс", stack);
    console.log(readFileSync(".aws-sam/personal/template.yaml", "utf8"));
    if (!await approve("Проверить аккаунт, загрузить сборку в S3 и подготовить набор изменений?")) return;
  }
  if (aws("sts", "get-caller-identity").Account !== account) throw new Error("Аккаунт AWS не совпадает.");
  if (deploying) return deploy();
  const { origin, table } = outputs();
  if (process.env.TEST_AWS_ENDPOINT && origin !== process.env.TEST_AWS_ENDPOINT) {
    throw new Error("Адрес тестового стека не совпадает.");
  }
  execFileSync(process.execPath, ["dist/owner/owner.mjs", action, argument], {
    stdio: "inherit", env: { ...env, HELPER_AWS_OWNER: account, HELPER_TABLE: table, HELPER_ENDPOINT: origin,
      HELPER_EXPECTED_ID: process.env.TEST_AWS_ENDPOINT && process.env.EXPECTED_ID },
  });
}

await main();
