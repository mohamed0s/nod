---
title: Living pages
description: Let Nod keep a tracker, dashboard or report as one page in Artifacts, and let a schedule keep it current. This page describes a fork of Nod.
sidebar:
  order: 11
---

:::note
Living pages are part of [mohamed0s/nod](https://github.com/mohamed0s/nod), a fork of Nod. Artifacts itself is n8n's.
:::

A living page is an HTML entry in **Artifacts** that Nod updates instead of sending a new file each time, such as a tracker it refreshes every morning, a dashboard or a report you'll come back to. Each update is a new version of the same entry.

## Ask for a page

Ask in chat, for example "make a page that tracks my reading list and update it every morning". Nod builds the page as one HTML file in its [workspace](/use/workspace/) and publishes it to **Artifacts**. When you ask for a change, Nod updates the same page.

A [schedule](/use/schedules/) that keeps a page current gathers fresh data on each run and publishes the page again, even after you reset the chat. If nothing changed, the page gets no new version. The page keeps its name whatever title Nod passes later.

An HTML file that isn't in **Artifacts** yet, such as one you attached, shows a **Keep in Artifacts** button in the file panel. Select it to give the file its own entry.

If you used the fork's earlier **Pages** tab, your pages moved to **Artifacts** with their names and versions the first time this version started. Links to the old tab open **Artifacts**.

## What a page can do

A page shows in the same sandbox as an HTML file in chat. Its scripts run apart from Nod, your sign-ins and your files.

- **No network.** A page can't load scripts, fonts, images or data from the internet, so Nod puts everything into the file. Charts drawn in the page work.
- **Read-only.** Forms don't submit, and nothing a page saves is kept.
- **Links.** When you click in a page, it can open a public `https://` address written in the page's own file, in a new browser tab, or in your default browser in the desktop app. A page can't open an address it builds while it runs, a local or private address, an `http://` address or Nod itself, and it can't open anything without your click. Links within the page move to their place. If a page tries to load a website in its place, Nod stops showing it.

## Who can change pages

| Change                | Who                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delete or keep a page | You, in **Artifacts**                                                                                                                                                                                                                        |
| Publish a living page | Nod, in work that started from your message, such as a chat or a task you asked for, and in your schedules. Never in work started by an app event or by Nod's own [proactive checks](/how-it-works/proactivity/), and never in helper agents |
| Read a page           | Nod, including helper agents. Nod's proactive checks can't use the pages tool                                                                                                                                                                |

Pages are your own private records, so publishing one skips the [trust check](/trust/). A page grants no permission: Nod treats what it shows as data, like any other content.

## Related resources

- [Schedules](/use/schedules/)
- [Workspace](/use/workspace/)
- [Untrusted content](/trust/untrusted-content/)
