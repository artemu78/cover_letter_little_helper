import assert from "node:assert/strict";
import { test } from "node:test";
import { zipSync, strToU8 } from "fflate";
import { launchExtension } from "./browser.ts";
import { endpoint } from "../packages/contracts/health.ts";

function pdf(text: string) {
  const stream = text ? "BT /F1 14 Tf 50 700 Td (" + text + ") Tj ET" : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let data = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = data.length;
    data += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const start = data.length;
  data += "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF";
  return { name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from(data) };
}

const docx = {
  name: "cv.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  buffer: Buffer.from(zipSync({
    "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      "<w:body><w:p><w:r><w:t>Разработчик</w:t></w:r></w:p><w:p><w:r><w:t>Тимлид</w:t></w:r></w:p></w:body></w:document>"),
  })),
};

test("Chrome recovers the approved original after a lost response and a stale second approval", async t => {
  const { browser, panelUrl } = await launchExtension(t);
  const deploymentId = crypto.randomUUID();
  const previews: string[] = [];
  let approved = false;
  let saved: unknown = { version: 0, text: "", facts: [], stories: [], cvVersion: 0 };
  await browser.route(endpoint + "/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/health") return route.fulfill({ json: { version: 1, mode: "local", deploymentId, capabilities: ["health"] } });
    if (path === "/v1/pair") return route.fulfill({ json: { token: "b".repeat(96) } });
    if (path === "/v1/chats") {
      const chat = { id: "one", title: "Тест", employer: "Компания", expires: Date.now() + 86400000 };
      return route.fulfill({ json: req.method() === "GET" ? [] : chat });
    }
    if (path === "/v1/chats/one") return route.fulfill({ json: { revision: 0, messages: [] } });
    if (path === "/v1/applicant") return route.fulfill({ json: { version: 0, instructions: "" } });
    if (path.endsWith("/consent")) return route.fulfill({ json: { approved: true } });
    if (path === "/v1/profile" && req.method() === "GET") return route.fulfill({ json: saved });
    if (path === "/v1/profile/export") return route.fulfill({ json: { markdown: "# Профиль\nВедущий разработчик · Private" } });
    const data = req.postDataJSON();
    if (path === "/v1/profile") {
      assert.equal(data.facts[0].disclosure, "Public");
      saved = { ...data, version: 2 };
      return route.fulfill({ json: saved });
    }
    if (path === "/v1/cv/preview") {
      assert.deepEqual(Object.keys(data).sort(), ["selection", "text", "version"]);
      previews.push(data.text);
      return route.fulfill({ json: { version: 0, proof: "test", cvId: crypto.randomUUID(), text: data.text, facts: [
        { id: "a", kind: "role", value: "Разработчик", original: { value: "Разработчик" }, change: "addition", disclosure: "Private" },
        { id: "b", kind: "role", value: "Тимлид", original: { value: "Тимлид" }, change: "addition", disclosure: "Private" },
      ], stories: [{ id: "s", text: "Вёл проект", factIds: ["a", "b"] }] } });
    }
    assert.equal(path, "/v1/cv/approve");
    assert.equal(data.approved, true);
    if (approved) return route.fulfill({ status: 409, json: { error: "conflict" } });
    assert.equal(data.facts[0].value, "Ведущий разработчик");
    assert.equal(req.headers()["x-provider-key"], undefined);
    approved = true;
    saved = { ...data, version: 1, cvVersion: 1,
      facts: data.facts.map(({ change, original, ...fact }: { change: string; original: unknown }) =>
        ({ ...fact, confirmed: true, source: "cv" })) };
    return route.abort("connectionreset");
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.goto(panelUrl);
  await page.getByLabel("Идентификатор развёртывания").fill(deploymentId);
  await click("Проверить подключение");
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await click("Подключить устройство");
  await page.getByLabel("Провайдер", { exact: true }).selectOption("openai");
  await page.getByLabel("API-ключ").fill("example-key");
  await page.getByLabel("Модель", { exact: true }).fill("example");
  await click("Сохранить модель");
  await page.getByText("Выбрана модель example").waitFor();
  const file = page.getByLabel("CV (PDF или DOCX)");
  await file.setInputFiles(pdf(""));
  await page.getByText(/PDF с выделяемым текстом/).waitFor();
  assert.equal(previews.length, 0);
  await file.setInputFiles(pdf("Developer and lead"));
  await click("Проанализировать CV");
  await page.getByText("Вёл проект").waitFor();
  assert.equal(await page.getByLabel("Сообщение").count(), 0);
  await click("Отменить");
  assert.equal(approved, false);
  await file.setInputFiles(docx);
  await click("Проанализировать CV");
  await page.getByLabel("Роль 1").fill("Ведущий разработчик");
  await page.getByLabel("Проверил историю с учётом изменений").check();
  const second = await browser.newPage();
  await second.goto(panelUrl);
  await second.getByLabel("CV (PDF или DOCX)").setInputFiles(pdf("Other CV"));
  await second.getByRole("button", { name: "Проанализировать CV" }).click();
  await second.getByText("Вёл проект").waitFor();
  await click("Одобрить весь профиль");
  await page.getByText(/Не удалось выполнить операцию/).waitFor();
  assert.deepEqual(previews, ["Developer and lead", "Разработчик\nТимлид", "Other CV"]);
  assert.ok(approved);
  await second.getByRole("button", { name: "Одобрить весь профиль" }).click();
  await second.getByText(/Профиль изменился/).waitFor();
  await click("Загрузить актуальный профиль");
  await page.getByLabel("Описание вакансии").fill("Тест");
  await click("Создать чат");
  await page.getByLabel("Сообщение").waitFor();
  const original = await page.evaluate(async id => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("cv");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const store = database.transaction("originals").objectStore("originals");
    const request = store.get(id);
    const file = await new Promise<File>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return { name: file.name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) };
  }, deploymentId);
  assert.equal(original.name, docx.name);
  assert.deepEqual(Buffer.from(original.bytes), docx.buffer);
  await page.reload();
  await click("Посмотреть и изменить профиль");
  assert.equal(await page.getByLabel("Роль 1").inputValue(), "Ведущий разработчик");
  await page.getByLabel("Уровень раскрытия").first().selectOption("Public");
  await click("Сохранить профиль");
  await page.getByText(/Версия 2/).waitFor();
  const [fileDownload] = await Promise.all([page.waitForEvent("download"), click("Скачать Markdown со всеми фактами")]);
  assert.equal(fileDownload.suggestedFilename(), "experience-profile.md");
  const { readFile } = await import("node:fs/promises");
  assert.match(await readFile(await fileDownload.path(), "utf8"), /Ведущий разработчик · Private/);
});
