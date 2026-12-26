import { isVacancy, sites, validVacancyId, type Vacancy } from "@helper/contracts";
import { reportExtensionError } from "./diagnostics.ts";

export function identify(url?: string) {
  if (!url) return;
  const { hostname, pathname, searchParams, protocol } = new URL(url);
  if (protocol !== "https:") return;
  for (const site of sites) {
    if (hostname !== site && !hostname.endsWith("." + site)) continue;
    let vacancyId: string | null | undefined;
    if (site === "linkedin.com") {
      vacancyId = /^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/.exec(pathname)?.[1];
      if (!vacancyId && pathname.startsWith("/jobs/")) vacancyId = searchParams.get("currentJobId");
    } else {
      vacancyId = /^\/vacancy\/(\d+)\/?$/.exec(pathname)?.[1];
    }
    if (validVacancyId(vacancyId)) return { site, vacancyId };
  }
}

// Chrome serializes this function into the isolated world of the requested tab.
function readPage(site: string, url: string) {
  if (location.href !== url) return;
  const text = (selector: string) => document.querySelector<HTMLElement>(selector)?.innerText.trim();
  if (site === "linkedin.com") {
    return {
      title: text(".job-details-jobs-unified-top-card__job-title, .top-card-layout__title, h1"),
      employer: text(".job-details-jobs-unified-top-card__company-name, .topcard__org-name-link, .topcard__flavor"),
      description: text("#job-details, .show-more-less-html__markup, .jobs-description__content"),
    };
  }
  return {
    title: text('[data-qa="vacancy-title"], h1'),
    employer: text('[data-qa="vacancy-company-name"], [data-qa="vacancy-company-name-link"]'),
    description: text('[data-qa="vacancy-description"], [itemprop="description"]'),
  };
}

export async function capture(tab: chrome.tabs.Tab): Promise<{ vacancy: Vacancy } | { error: string }> {
  const identity = identify(tab.url);
  if (!identity || tab.id === undefined) {
    return { error: "Откройте вакансию на hh.ru, LinkedIn или zarplata.ru либо вставьте описание вручную." };
  }
  try {
    const [page] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: readPage, args: [identity.site, tab.url!],
    });
    const vacancy = { ...identity, ...page.result };
    if (isVacancy(vacancy)) return { vacancy };
  } catch {
    reportExtensionError("vacancy.capture");
    return { error: "Нет доступа к странице. Проверьте разрешения расширения или вставьте описание." };
  }
  return { error: "Не удалось прочитать вакансию. Проверьте, что страница загрузилась, или вставьте описание." };
}

export const captureKey = (id: number) => "capture/" + id;
