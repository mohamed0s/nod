---
title: Job search
description: Keep your CVs and job profile in Nod, find and score jobs from scans, Telegram channels and alert emails, follow the companies and the people you invited, get a referral message for each accept, pace invites in waves, pair a browser helper, apply on a company's own site when referrals don't work out, and see what stays private. This page describes a fork of Nod.
sidebar:
  order: 10
---

:::note
The job search is part of [mohamed0s/nod](https://github.com/mohamed0s/nod), a fork of Nod. Nod from n8n doesn't have it.
:::

The **Jobs** page holds the jobs Nod found for you, the companies behind them and the people you invited there, your CVs, your job profile, your referral message templates, the sources Nod looks in and the browser helpers you paired. Nod uses them to find, check and score jobs with [career-ops](https://github.com/career-ops-hq/career-ops), which runs in Nod's [workspace](/use/workspace/). Each tab, and each company, has its own address, so refreshing the page, **Back** and a saved link keep your place. Unsaved edits to a CV, the profile or the templates stay while you move between the tabs, a dot marks the tab that has them, and Nod asks before you leave the page with them. What you type while a save is running stays too, as an unsaved edit.

## Add a CV

1. Open **Jobs** in the sidebar.
2. On the **CVs** tab, select **Add a CV** and choose a PDF or Word (`.docx`) file.

Nod saves the file and starts a task, **Convert the CV I just added for job search**, with the file attached. In it, Nod:

1. reads the text and saves it as the CV's text (Markdown);
2. for a Word file, makes a PDF from that text;
3. drafts your job profile from the CV;
4. asks you at most one short question, only for something it can't tell from the CV.

You can also send a CV from your phone: attach it in chat or Telegram and say it's a CV. Nod adds it to the same list. Either way, Nod checks what the file really is, so a file that only has a `.pdf` or `.docx` name is refused.

## The main CV

Your first CV becomes the **main** CV. Nod scores jobs against it and sends it, unchanged, when it asks someone for a referral:

| You uploaded | The PDF Nod sends                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------- |
| A PDF        | The file you uploaded, even after you edit the CV's text                                          |
| A Word file  | The PDF Nod made from the CV's current text. When the text changes, Nod makes the PDF again first |

To switch, select **Mark as main** on another CV, or tell Nod "make my _name_ CV the main one". Nod uses it from its next step on.

Nod tailors a CV only when it applies on a company's own application form, and always starts from the main CV. Scoring and referral requests never change your CV.

## Edit, archive and delete

- **Edit** changes a CV's name or its text. If Nod saves a newer version while you're editing, the card says so, and your edit is kept until you save or load the newer version.
- **History** lists the last 20 versions of a CV's text, from you or from Nod. **Restore** brings one back as a new version. The **Profile** tab has the same for the profile.
- **Archive** takes a CV off the list and keeps its files. If it was the main CV, the most recently changed one becomes main.
- **Delete** removes the CV and its history. Nod deletes its uploaded file and PDF at its next file cleanup, unless a chat message still shows them.

## The profile

The **Profile** tab shows what Nod drafted from your main CV: the name and one-line introduction it uses in messages, your location, target roles, regions, languages, programmes and tracks, work authorization and links. A programme can name the company that runs it, as in `Graduate Programme @ Example Corp: Data, Cloud`: messages to people there ask about the programme, and messages to people anywhere else about the job Nod found at their company. It also holds how many invites a day and a week to send, after how many days without an accepted invite or a reply someone has had their chance, the [waves](#waves-and-limits): how many people to invite at a company at a time, and at most, and how much Nod [applies](#applying) by itself: how many apply tasks it starts a day (3), and how many postings it applies to at a company (2).

A scan needs at least one target role and one region, and a referral message needs your name and whatever your saved templates use: your introduction for `{my_intro}`, and a programme, with a track, for `{programme}` and `{track}`. Until those are there, **Get started** at the top of the page lists what is missing. Everything else is optional. Change a field and select **Save profile**, or tell Nod in chat. When something can't be saved, Nod says which field and what it needs. An emptied number is never saved as 0: Nod keeps the saved one until you enter another. If the profile changed since you opened it, Nod doesn't save your version and asks you to reload it.

## Message templates

The **Templates** tab has one referral message per language. Pick the language from the list, or **Other language** to type a tag such as `pt-BR`. Arabic and other right-to-left languages are shown right to left.

Nod fills these placeholders for each person: `{greeting}`, `{first_name}`, `{company}`, `{programme}`, `{track}`, `{role}`, `{my_name}` and `{my_intro}`. Select a field under the message to insert it where the cursor is. A template with any other placeholder, or with a brace missing around one, isn't saved, and Nod names it. There is one template per language, however the tag is typed: `en-us` is saved as `en-US`.

`{greeting}` comes from the template's greetings, by the time in your time zone when the message is shown: **Morning** from 5:00 to 11:59, **Afternoon** from 12:00 to 16:59 and **Evening** from 17:00 to 4:59, or **Any time** when that one is empty.

The examples are used until you save your own.

## Where jobs come from

Nod looks for jobs in the sources that are on, on the **Sources** tab:

| Source                              | How Nod reads it                                                                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company career sites and job boards | career-ops scans the companies you follow and a few remote job boards through their public APIs, such as Greenhouse, Lever and Ashby. Your target roles and regions decide which postings it keeps |
| Careers pages you add               | In the same scan: through the hiring system's public API when career-ops knows it, otherwise Nod reads the page itself, without signing in                                                         |
| Weekly sweep (off at first)         | career-ops reads every company that Greenhouse, Lever and Ashby list publicly, once a week                                                                                                         |
| The career-ops Map (off at first)   | Nod's server asks [career-ops' shared list](#the-career-ops-map) of over 2 million jobs for new ones open to people in your country                                                                |
| Telegram channels                   | Nod reads the public web preview of each channel you add (`t.me/s/<channel>`), without signing in, and remembers the last post it read                                                             |
| Job-alert emails                    | Nod's server reads recent [job alerts in your Gmail](#job-alert-emails), once each, and takes only the title, company, place and link of each job                                                  |
| Boards without an API               | Nod's own browser, on search result pages only, without signing in                                                                                                                                 |

A scan keeps a posting when both match:

- **Its title** contains one of your target roles, or a looser form of it: "DevOps Engineer" also finds "DevOps Specialist", and "Cloud Engineer" also finds "Cloud Security Engineer". Add the other names of your work as roles too, such as Site Reliability Engineer.
- **Its place** is one of your regions, a main city of your country, a wider area that contains your country, such as EMEA or the Middle East, or open to everyone. Remote jobs name who may apply as their place, so "Remote, US only" is left out. When a job names only a smaller town, add that town to your regions.

The job boards in the scan list mostly remote jobs at foreign companies. For local jobs, add your country's job boards and employers under **Careers pages**: a job board's search results work as a page too.

Until your profile has a target role, a scan reads only the companies and careers pages you follow: without one it can't tell which postings on the boards fit, so it leaves the boards and the weekly sweep out.

Nod saves only links to public `http` and `https` addresses. A posting saved earlier with a link to this computer or a private network shows without it.

The same job from two sources shows once, with both sources: Nod matches postings by their link and by company, title and place.

When a posting's link is on a site your rules tell Nod to avoid, Nod doesn't open it. It looks for the same job on the company's own careers page instead, and otherwise scores it from what the alert says.

### The career-ops Map

[The Map](https://career-ops.org/map) is a list of jobs from the job boards of more than 50,000 employers, kept by the career-ops project. Turn it on with **The career-ops Map** on the **Sources** tab, or ask Nod to. It finds local jobs that the remote job boards don't have, and employers you don't follow.

- **What it sends:** the words of your target roles, your country and the date to search from, to `mcp.career-ops.org`. Never your CV, name, profile or applications. Like any website, that server sees your internet address. The project says it doesn't store your searches: see its [privacy notice](https://career-ops.org/privacy#index-server).
- **What it needs:** a target role, and a country in your profile's regions or location.
- **How far back:** the last 30 days the first time, then what is new since the last run.
- **Which jobs:** the ones whose title matches a target role and that people in your country can apply for, remote ones included.

While it's off, Nod sends the Map nothing. career-ops' own scans never use it.

### Job-alert emails

Nod's server reads your job alerts itself, through your Gmail connection, without a model. It looks at emails from job boards, such as LinkedIn, Indeed, Bayt and Wuzzuf, and at emails with words such as "jobs" or "job alert" in the sender or subject. Emails about your own applications or interviews are left alone, and so are LinkedIn's accept and message emails, which belong to [Job mail](#job-mail). Gmail's sender check must show that the email really comes from the address it names. While **Job-alert emails** is off on the **Sources** tab, Nod doesn't read any of them.

- **Which account:** the one you chose under **Job mail** on the **Sources** tab, or your only connected Gmail. With more than one connected and none chosen, Nod asks you to choose.
- **How far back:** the last 2 days, or since the last time it read them when that is longer ago, up to 7 days. Each email is read once, and one run reads at most 100; the next one reads the rest.
- **What it can't read:** some boards hide the job behind a redirect link. Nod doesn't open links from alerts, so such an email adds no postings.

## The Job radar

When Nod drafts your profile, it offers the **Job radar** once: every morning at 07:30 in your time zone it looks in every source that is on, gives each new posting a short check, fully scores the five best, and sends you one short message with the new jobs worth a look, each with its score, company, title and link, then the accepts waiting for your message, the [follow-ups](#follow-ups) due, the replies since yesterday and the companies whose next wave opened. It sends the message when any of these has something, even on a day with no new jobs, and nothing only when all of them are empty. The radar is also where Nod makes the [Job mail](#the-job-mail-schedule) and [weekly report](#the-weekly-report) offers, once each, if you haven't had them in chat. The weekly sweep runs only when its last run was 7 or more days ago; the **Sources** tab shows when that was. It's a normal schedule, so you can change or pause it on the **Scheduled** page.

You can also start it yourself: **Look every morning**, in **Get started** on the **Jobs** page, sends Nod the request in chat. The step is done while a Job radar schedule is on, and comes back while it's paused.

Nod also suggests a few public Telegram job channels for your regions and roles. It saves only the ones you accept.

## Postings

The **Postings** tab lists the jobs Nod found, best score first. Search by title, company or place, and filter by status (new, shortlisted, applied, skipped or all), score and source. The number on each status counts what matches your search and filters, and **Show more** goes on until every match is shown. **Look for jobs now** asks Nod in chat to look in your sources once. Each posting shows its score, marked **quick look** until Nod has read the whole job and scored it in full. For a job on Ashby, Greenhouse, Lever, Recruitee, SmartRecruiters or Workable, Nod first reads what it asks for, such as the years of experience, from that system's public data, so the quick look knows more than the title; a job known only by its title scores at most 3.5. Nod reads these systems again when it starts and every 12 hours: a job that is no longer there shows **Closed**, goes to the end of the list and stops counting as an open posting. A posting also shows Nod's one-line reason and where it came from. Its title opens the job in a new tab. A posting Nod [applied to](#applying) shows **Applied on** with the date, the site's reference and its tailored CV, and **Apply task** opens the task that applied.

Select **Shortlist** or **Skip**, or **Back to new**. Select **I applied** when you applied yourself, for example in your own browser. Your choice stays: the Job radar changes the status of new postings only. If a posting changed since you loaded the list, Nod doesn't save your change and asks you to reload.

**Delete** removes a posting for good, after you confirm, with the record of your application when you applied to it. While the company's apply task is open, it can't be deleted: stop that task first. A scan, alert or channel never brings that link back, nor the same job (company, title and place) from another link for the next 90 days. To hide a posting but keep it, use **Skip**.

## Sources

The **Sources** tab lists your Telegram channels, with when Nod last read each one and why a read failed, and which scanners are on. Add a channel by its name, `@name` or `t.me` link, turn one off, or remove it. Under **Careers pages**, paste the link to a company's own careers page to have every scan read it too; Nod takes the company's name from the address, or enter it yourself. Only public `http` and `https` addresses work, and never a LinkedIn page. The pages are read while **Company career sites and job boards** is on, and a page also shows as **Careers page** on its company. Scanner switches take effect from Nod's next run: the Job radar and other scheduled work never import from a source that is off. The tab also has [Job mail](#job-mail): the Gmail account linked to your LinkedIn, the Job mail schedule and what its last run found.

## Companies and people

The **Companies** tab lists each company with open postings or people, with its best score and how many people you invited, how many accepted, how many you asked for a referral and how many replied, with a badge for the last email the company sent you (**Interview**, **Rejected** or **Email reply**) and one for [follow-ups](#follow-ups) due. Every posting joins its company by name, so "Example Co" and "Example Co, Inc." are one company. So are a company LinkedIn shows as "Example Co, now Something Else", "Example Co, formerly Something Else" or "Example Co (Zedland)" and plain "Example Co": Nod keeps the first name it saved and shows the others under **Also saved as**. Two companies with different LinkedIn pages stay apart, even with a similar name. When a name under **Also saved as** is another company, select **Not the same**: Nod keeps it apart from then on, and what is already saved stays where it is. When one company still appears twice, open the one to keep, select **Merge** and choose the other: its people, postings and finished apply task move over, so invites, waves and no luck count together. A company with an open apply task has to be the one you keep; Nod says so when it isn't. A posting whose company is hidden, such as "Confidential" or "N/A", joins no company.

Search the list by name, or filter it:

| Filter                  | Shows companies where                                           |
| ----------------------- | --------------------------------------------------------------- |
| Waiting for an accept   | someone you invited hasn't accepted yet                         |
| Accepted, not asked yet | someone accepted and you haven't asked them yet                 |
| Asked, no reply         | someone you asked hasn't replied yet                            |
| Replied                 | someone replied, or the company answered you by email           |
| Next wave               | its next [wave](#waves-and-limits) of invites can start         |
| No luck                 | you ticked **No luck, apply here**, or Nod counts it as no luck |

Select a company to see its people and postings. **People on LinkedIn** opens the company's own list of people there, and **Find it on LinkedIn** opens LinkedIn's company search for its name until Nod knows its page, which a [browser helper](#a-paired-browser-helper) saves when you log an invite. A posting has the same link, so a good job is one click from the people there, and the people you invite after that click are saved [for that job](#the-job-each-person-is-asked-about). They are plain links for your own browser: Nod never opens or checks them. Each person shows their status and when it changed, **Open profile** and, once Nod knows their LinkedIn member ID, **Message**. Both open LinkedIn in a new tab for you; Nod itself never opens them. Change a person's status from the list next to them, for example to **Asked** after you send your request. Going back to an earlier status undoes a mistake, after Nod says what that clears and you confirm: that status keeps its original date, the later dates are cleared, and today's invites and the wave don't change. Back at **Invited**, Nod also drops the prepared message unless you edited it, and prepares and announces it again when the person really accepts. Under a person who accepted is their [referral message](#referral-messages). Each company also shows its [wave](#waves-and-limits), and the list shows today's and this week's invites against your limits.

**Delete** on a person removes them with their dates and message. An invite from the last week still counts toward today's and this week's limits afterwards, without a name, because LinkedIn counts it too. **Delete** on a company removes it with its people and its postings, which no scan brings back; if Nod later finds another job there, the company appears again without its people. While its apply task is open, a company can't be deleted: stop that task first. Each delete asks you to confirm, and can't be undone.

### Tell Nod who you invited

You invite people on LinkedIn yourself. A [paired browser helper](#a-paired-browser-helper) can log them as you go. Without one, select **Add a person** on the **Companies** tab, or on a company, and enter their LinkedIn profile link, the company, their name and whether they are **Invited** or already **Accepted**. It needs no model, and someone added as accepted gets their [referral message](#referral-messages) at once. Someone already in your list isn't added twice: Nod says where they are. You can also tell Nod in chat or Telegram, for example "I invited Sam Example at Example Co" with their profile link, or share a profile from the LinkedIn app to Nod on Telegram and add "Sent". Nod saves them as invited under that company. Say when someone accepts, when you ask them, and when they reply or refer you, and Nod updates them. From chat, Nod never moves someone back to an earlier status, such as from accepted to invited, unless you say the later one was a mistake.

### The job each person is asked about

Nod remembers one job or programme for each person, so their message never asks about another one. It's saved when you invite them, and Nod's own pick can still get better until you ask them, as when a job turns up at a company where only your general programme fitted:

- **What you chose for the company.** **Invite people here for**, on a company and in a browser helper, lists your programmes there, the jobs Nod found, and **Another position…** for one you type. Opening a company's people from a posting chooses that posting for the invites that follow.
- **What Nod picks** when you chose nothing: the one programme of yours that names this company, otherwise the best open job there that scores 3 or more (a job Nod read in full comes before one it had only a quick look at), otherwise your only programme without a company, or your one target role. When none of these fits, Nod asks you.

A person's card and the message you get when they accept say when the job is Nod's pick. Change it with **Ask them about** on their card or in the helper, or tell Nod in chat, for example "Ask Sam about the data analyst job": Nod makes their message again. Choosing another job for the company also changes the people there whose job Nod picked, and keeps the ones you chose. Someone you already asked keeps the message you sent. Choosing a job you skipped puts it back on your shortlist. When you go back to **Nod picks** and nothing fits, the people who got your earlier choice from the company have no job again, and Nod asks you. When a job closes, or you skip or delete it, the cards of its people say so, and their next message asks about another one.

### Referral messages

When someone you invited accepts, Nod prepares the message you send them, by itself:

1. **It fills your template without a model.** `{first_name}` is their first name, without a title such as "Dr." and with both parts of a name such as "Abdel Rahman", `{company}` the company in its short form ("Example Corp" for "Example Corp, now Example Group"), `{my_name}` and `{my_intro}` come from your profile. `{programme}`, `{track}` and `{role}` come from [the job they're asked about](#the-job-each-person-is-asked-about). When it isn't part of a programme, a template without `{role}` names the job in place of `{programme}`, and one with both takes your only programme that fits. A job without a track takes the programme's one track, your only one, or the one in its title. `{greeting}` stays as it is and is filled in for the time of day whenever the message is shown. When something the template uses has no value, Nod saves no message and says what it needs. Choose the job on that person's card, or type the track or their name there and select **Make it**, or tell Nod in chat; Nod keeps it for that person. Your own name and introduction go on the **Profile** tab.
2. **The language** is the one you chose for that person, otherwise the one Nod guesses from their profile through **Language by country** on the **Profile** tab, otherwise your default message language. Nod uses the template for that exact language, then its base language (`ar` for `ar-EG`), then your default language's template.
3. **Nod's small model tailors it once.** It gets your filled-in message, in each language you have a template for when you haven't chosen one, and the person's name, headline and company as data, never as instructions; their first name and company inside your message count as data too. It may change only what fits this person, such as Arabic gender agreement, the form of their name, the spacing around the greeting, or the few words around the job when they don't suit it, such as a track that only repeats the job's name. It keeps your words, facts, order and length, invents nothing about you or them, and adds no claim, flattery or request. It also writes one or two sentences on what it changed and why. Nod sets its version aside, and keeps your template filled in, when it picks a language you have no template for, leaves a field such as `{company}` in, drops the greeting, no longer names the job or the company, adds anything your message didn't have that looks like a link, a web or email address, a handle or a phone number (including formatted links), or makes the message much longer or shorter; the message says why. It tries a second time before it gives up. The same happens when the model fails or none is set up. This runs in the background, a few at a time, and each request shows in **Usage** like Nod's other small model requests.
4. **Nod tells you once** on Telegram or WhatsApp, in the chat where you last wrote to Nod (Nod's chat, not a bot's topic): who accepted at which company, the job the message asks about, **Open profile** and, when Nod knows their member ID, **Message**, and the message ready to paste. When you already asked someone else there, or someone there referred you, it says so. The message uses your **Any time** greeting when the template has one, because you may paste it later. It comes as a code block, exactly as saved, so tapping it copies it on Telegram; when it can't arrive in one piece, Nod asks you to copy it from the **Companies** tab instead. For your first 10 messages it adds what it changed and why. You get one message per accept, and another only if you moved the person back to **Invited** and they accept again, even when a helper, the connections list and a chat message report the same accept at once. When Nod couldn't fill the message at first, it says what it needs, and sends the message itself once more when it's made. It reaches you only after you've written to Nod there at least once, and on WhatsApp only within 24 hours of your last WhatsApp message to Nod. It sends nothing to the person: you paste the message on LinkedIn yourself and attach your main CV.

After you send it, write "sent to" and their name to Nod, or select **Asked** on their card, so Nod can follow up. When you change a template, the messages still waiting to be sent are made again from it, except the ones you edited.

Replying to that message on Telegram or WhatsApp starts a new message to Nod; it doesn't answer anything Nod asked before. A bare "yes" sent after it doesn't approve an earlier question either: answer that question by replying to it.

On the **Companies** tab, each message shows its state (template filled in, tailoring, tailored, not tailored, edited or needs details), with **Copy**, **Edit**, **Remake** and the **Language** list. **Edit** saves your own version; Nod never replaces it by itself, and a tailoring that finishes after your edit is dropped. **Remake**, another job and another language there make the message again, and replace your edits. Nod in chat, the helper and a language set in chat keep your edits, unless you ask Nod to replace them. If the message changed since you opened it, Nod doesn't save your change and asks you to reload.

You can also ask Nod in chat for a message, or to change one. In chat, Nod changes only what you ask, under the same rules, and for your first 10 messages it says what it changed and why.

### Waves and limits

Nod suggests inviting a company's people in waves: 5 at a time, up to 10 a company, by default. Each company shows where it is:

| Wave line                   | Means                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Wave 2: invite 3 more today | the wave has room; the number also stays within today's and this week's invite limits                          |
| Wave 1 is full              | someone you invited is still within their chance; the line says when the next wave opens, or who waits for you |
| Wave 2 can start            | everyone invited so far had their chance and fewer than the most were invited                                  |
| Someone referred you here   | the waves stop at the first referral                                                                           |
| All 10 invited              | the most were invited and everyone had their chance                                                            |

Someone had their chance when they didn't accept within 7 days of your invite, didn't reply within 5 days of your referral request, wrote nothing more within 5 days of their reply or your follow-up to it, or declined. Someone who accepted and waits for your request is still within their chance. Today and this week follow your time zone: this week is today and the six days before it. Change the sizes and days on the **Profile** tab.

Nod can't stop an invite you send. Invites past your limits are still logged, and the counts say plainly that you're over.

### No luck

Nod counts a company as **no luck** when everyone you invited there had their chance and nobody referred you. Below the most people to invite there (10 by default), it waits 7 more days for you to invite others, and the wave line says on which day it will count, so a small company with nobody left to invite isn't forgotten. Choosing a job to invite people for, or opening a company's people from a posting, also gives it 7 more days, so Nod doesn't start applying for a job you're still inviting people about. Your tick overrides it both ways. When a company with open postings comes to count as no luck, Nod [applies](#applying) there by itself. Select **Keep trying** to keep a company open, and **Let Nod decide** to go back to the waves.

### No luck, apply here

Tick **No luck, apply here** on a company to give up on referrals there. Nod starts one [task](/use/tasks/) for it, **Apply for the company I marked no luck**, and **Open the apply task** shows it. Its questions and results come to Nod's chat, like those of any task. Ticking again, or from two windows at once, never starts a second one. When the company already has an apply task that Nod started by itself, or one that's done, your tick sends the same words to that task, so Nod goes on there with your request. While that task waits for your answer to a question, your tick sends nothing and the Jobs page says to answer its question first. Unticking keeps the task. If the task couldn't start, or was deleted, select **Start the apply task**.

## Applying

When referrals at a company don't work out, Nod applies for you on the company's own careers site, one posting at a time, with a CV tailored to that posting.

### What starts it

- **Your tick.** **No luck, apply here** starts the company's apply task at once.
- **Nod, by itself.** When a company with open postings comes to count as [no luck](#no-luck), Nod starts its apply task, **Apply for a company that counts as no luck**. It does so for at most 3 companies a day in your time zone (**Apply tasks Nod starts by itself a day** on the **Profile** tab), never for a company where someone referred you or one you keep trying, and never twice for the same company. During your quiet hours, the task waits until they end. It starts none while Proactive work is off in **Settings**, no model is set up, your main CV has no text yet, your profile lacks your name, a target role or a region, or a check of your job mail is due or failed, for example after your computer was off for a week, because an accept may wait there; the task starts once that is fixed. The company's page says so, instead of promising a task that can't start. Set **Apply tasks Nod starts by itself a day** to 0 to turn this off.

**Automation**, at the top of the **Jobs** page, says whether Nod can apply by itself right now. When it can't, it gives one line for each reason, with where to fix it: no rule that lets it apply, Proactive work off, quiet hours, today's limit reached or set to 0, job mail not read yet, no main CV with text, an unfinished profile, or no model. Nod reads these from the same checks it uses before it starts a task. To tell whether one of your rules lets it apply, it asks your small model once each time your rules change.

A company has at most one apply task, however it starts: a tick while Nod is starting one, or Nod finding the company again later, leads to the same task. The company shows **Apply task: ticked** or **started automatically**, with **working**, **needs you** or **done**.

### Your rule

A task Nod starts by itself carries no words from you, so only your [rules](/trust/approvals/#your-rules) let it act there. Send Nod this rule once in chat:

> When a company is marked no luck, apply to its matching jobs on its own careers site with a tailored CV. Ask me before the final Submit.

With the rule, Nod fills in the forms on the company's own site and asks you before each final Submit, because the rule says so. If you change your rule, the trust check follows the new wording: keep "Ask me before the final Submit" in it unless you want Nod to submit by itself. Without it, a task Nod started by itself only chooses the postings and checks for an earlier application, which costs little, tells you once what the rule would let it do, and stops. Reply to it, or tick **No luck, apply here**, to let it continue. In a task you ticked, your tick asks Nod to apply at that company, and the [trust check](/trust/approvals/) asks you about any step it doesn't cover.

### What Nod does

For each posting, at most 2 at a company (**Applications a company, at most**):

1. **Chooses** the open postings that match your target roles best, and scores a posting fully first when it has no full score.
2. **Checks for an earlier application** at that employer for that role, in the posting's status and, when Gmail is connected, in your job email, read-only.
3. **Finds the job on the company's own careers site** with Nod's own browser. A LinkedIn or job-board link only tells Nod which job to look for there. Nod can't tell a company's real careers site from a look-alike, so it asks you **Apply at** _company_ **on** _site_**?**, with the exact address, before it first enters anything there: typing, pressing a key other than Enter, choosing an option, ticking a box, dragging, uploading, running a script that changes the page, or clicking anything other than a plain button or link. It also asks before a button or link click there that the trust check doesn't count as reading. Only your yes lets Nod use that site for that company. It asks once per site and company, in every apply task, on top of the trust check. After a no, Nod enters nothing on that site for that company. On a shared job site, such as Lever or Greenhouse, the site is the part of the address that names the company, and when the address doesn't name one, Nod enters nothing there and opens the company's own job page instead.
4. **Makes a tailored CV** from your main CV, which must pass career-ops' fact and ATS checks. Your main CV doesn't change.
5. **Prepares an answer sheet** from your CV and profile. An answer your files don't give stays blank, and Nod lists it for you.
6. **Signs in or creates an account** only through [Vault](/trust/vault/) and the trust check. A CAPTCHA is handed to you in Nod's browser.
7. **Fills in the form and stops before the final Submit.** Nod shows you in the chat what it will send: the posting, the form page's exact address, each field, the blanks and the CV file. While your rule or your tick asks for it, as the rule above and the tick do, Nod asks you, and your yes to that question submits it, once. After a no, it stays unsent.
8. **Records it.** After a confirmed submit, the posting shows **Applied on** with its date, the site's reference and the tailored CV. A submit that failed or was interrupted may still have gone through, so Nod never repeats it: it looks for a confirmation on the site or in your email instead.

### What Nod asks you first

- Every final Submit, while your rule or your tick says so, as the rule above and the tick do.
- The first time it enters anything on a site for a company, as [What Nod does](#what-nod-does) lists.
- Creating an account on a careers site, unless your rule or your words say Nod may.
- A required answer your CV and profile don't give.
- Anything else your rules ask Nod to check with you first.

### What Nod never does

- Open LinkedIn, or use Easy Apply or a job board's own apply button.
- Apply to every matching posting at once: each submission is its own decision, and Nod's guide keeps to your limit for each company. Nothing on the server counts it; while your rule asks before each final Submit, your yes is what holds it.
- Guess a legal answer: work authorization or sponsorship, willingness to relocate, salary, legal declarations, accommodation choices, or disability, veteran and demographic questions. It keeps pay period, currency and base versus total pay apart, and notes when "remote" has a country or time-zone limit.
- Submit the same application twice.

### Finish in your own browser

When a site signs in only with Google or another account Nod can't use, or keeps showing a CAPTCHA, Nod stops and sends you the answer sheet and the tailored CV with the application link. Finish the application there, then select **I applied** on the posting so the Jobs page shows it.

### Costs

One application can use a lot of model tokens: the careers site, the score, the tailored CV and the form together often take 100,000 to 300,000. They count like any other work, so a long application can reach the [task check-in](/use/spending/#task-check-ins) and ask you before it continues. On a ChatGPT plan, the check-in counts plan usage at API prices.

## A paired browser helper

A browser helper is a companion you install separately; it isn't part of Nod or of this fork. Once paired, it reaches Nod through a few routes of its own, only on this computer, and can:

- log people you invited, under their company;
- add the LinkedIn member ID of someone you invited who has none yet, so **Message** can open a chat;
- mark people you invited as accepted, from a list of their profile links;
- show a company's people, and the invites you sent today and this week (today and the six days before it, in your time zone) against the invite limits on the **Profile** tab;
- show who accepted and is waiting for your message, with the prepared message, its language, what Nod changed and why, and the company's wave;
- choose the job people are invited for at a company, and the one a person is asked about, and copy that job's link;
- switch the language of a person's message, which makes it again, unless you edited it;
- make the message for someone who accepted before Nod prepared messages;
- download your main CV;
- change a person's status, and tick **No luck, apply here**, which works like the box on the **Companies** tab.

Its key opens nothing else in Nod.

### Pair a helper

1. On the **Jobs** page, open **Helper** and select **Pair a helper**. Nod shows a one-time code and copies it.
2. Run the helper's own pairing script, as its instructions say. It proves it has the code without sending it, and Nod sends the helper's key back encrypted under the code, so a program pretending to be Nod learns neither.

A code works once, for 10 minutes, and five wrong codes cancel it. Pairing the same helper again replaces its old key. The **Helper** tab lists paired helpers with when each was last used, and **Revoke** cuts one off at once.

A helper works only with a Nod that listens only on this computer, and reaches it only at `127.0.0.1`: the desktop app, or a source run whose server listens on `127.0.0.1` itself. A server in a container, or a self-hosted server with a public address or a server token, can't use one. The desktop app uses port `4310` when it's free, so a helper finds Nod after every restart, and writes its port, process ID and program path to `engine-port.json` in its profile at each start, so a pairing script can check that it's talking to the app. If Nod had to take another port, pair the helper again.

### What Nod accepts from a helper

Nod treats everything a helper sends as data, never as your words. Names and headlines are saved as plain text, profile links must be `https://www.linkedin.com/in/…`, and anything too long or shaped differently is refused. Someone Nod already has keeps their status and company. A helper never replaces a member ID Nod already has or joins two people into one; Nod refuses it and keeps both as they are. A list of profile links marks only people you invited as accepted; nobody else is saved.

Each paired helper can start at most 5 apply tasks and add at most 30 new companies in a day. Past that, Nod answers with the time until the limit frees up. To save an invite at a new company sooner, or to start another apply task, use the **Companies** tab or tell Nod in chat.

## Job mail

Nod can read the job mail in your Gmail and keep the **Companies** tab current for you: who accepted your invite, who replied on LinkedIn, and which companies answered your application. It reads three kinds of email:

- LinkedIn's "accepted your invitation" emails;
- LinkedIn's emails about a new message;
- emails from a company you applied to or asked someone at, from its own domain or from a hiring system it uses, such as Greenhouse, Lever, Ashby or Workday.

It reads no other email for this, and it never replies to one, messages anyone, or changes your calendar because of one. It only records what happened and tells you.

### The mailbox

Nod reads job mail only in the Gmail account you linked to LinkedIn. Choose it once on the **Sources** tab, under **Job mail**, or tell Nod in chat. Nod never guesses it, even when you have one Gmail account connected. Until the account is chosen and the schedule is on, **Get started** at the top of the page keeps the step, because job mail is the main way Nod notices an accept. When a check can't read the mailbox, **Job mail** on the **Sources** tab says when and why, until a check works again. No mail is lost: the next check reads the same time again. Nod messages you about it once, when checks have failed for three hours. **Check now** there reads the mailbox at once, without a chat.

### The Job mail schedule

Choose the account, then select **Check it every 30 minutes**, in **Get started** or on the **Sources** tab: it sends Nod the request in chat, and Nod makes the **Job mail** schedule there. Once your Gmail is connected and you invited someone, Nod also offers the schedule once, in chat or in a Job radar message: every 30 minutes from 08:00 to 22:30 in your time zone, it checks that account for job mail since the last run, and up to 14 days back after a pause. It watches the account, so when no new mail arrived, the run is skipped without a model call. Pausing automatic preparation doesn't stop it: the watch checks the account itself. Like any schedule, you change or pause it on the **Scheduled** page.

Each run asks Nod's server to read the job mail. The server searches the account itself, through your Gmail connection, and matches the emails without a model, so their text never passes through the conversation and the model can't supply emails of its own. Nod messages you only about an accept or reply it couldn't match, or a problem.

Only that schedule's runs, and work that started from your message, can apply job mail to your records. That includes a task the run starts, the follow-up after you answer one of its questions, and a run that resumes. Another schedule, an email or app event, Nod's background preparation and helper agents can't. Nod accepts as the Job mail schedule only a schedule made from your message in the chat where you said yes, and stops when that message is no longer available.

### How Nod matches

- **An accept** counts only when it comes from LinkedIn's own address and Gmail's sender check (the first `Authentication-Results` header) shows DMARC passing for linkedin.com and LinkedIn's signature passing. An email that fails the check is counted on the **Sources** tab and never applied. Nod finds the person by the profile link or member ID in the email, when the name in the email agrees, and otherwise by their exact name among the people you invited. The first profile address in the email says who accepted, because LinkedIn can add other people below. When that isn't the person you invited, someone else with the same name accepted, so Nod lists it instead; your own address doesn't count, when your LinkedIn link is in **Links** on the **Profile** tab. A match becomes **Accepted**, and you get the [referral message](#referral-messages) as with any accept. When nobody matches, more than one person has that name, or the matching person has no name saved, Nod changes nothing, asks you who it is, and lists the accept with its name and date on the **Companies** tab, under **Accepts Nod couldn't match**. Choose the person you invited and select **That's them**, select **Add them** when they aren't in your list yet, or **Dismiss** it. The person becomes **Accepted** on the day of the email. LinkedIn's email gives only a first name, so Nod tells people with the same first name apart by the profile link in it. It tries a waiting accept again on every check, for when you add the person later. Each email is one entry, and Nod drops it 30 days after the accept. An entry also goes away when someone with that name moves from **Invited** to **Accepted** another way, or is added as accepted. When this list is new to your Nod, it reads the unmatched accepts of the last 14 days once more, so none that came before the list are lost.
- **A reply on LinkedIn** moves the person you asked to **Replied**, and the message Nod sends you names the job you asked about, with its link. Someone you haven't asked yet, such as a contact who only says "Welcome!", stays **Accepted**, because your request is still to be sent, and Nod tells you once that they wrote first. Each later message from someone who replied counts as a new reply, so a conversation that goes on isn't taken for silence. A message from someone who isn't in your job search is left alone.
- **A reply from a company** is matched by the sender's domain to the company's careers site, when the email also names the company, one of its jobs or links to its posting, or, from a hiring system, by a link to your application or the company's name. Gmail's sender check must show a passing signature from the sender's own domain. Sign-in emails are skipped. Nod's small model labels it **interview**, **rejection**, **other** or **unrelated**: an unrelated email, such as a calendar notice, is dropped without a message to you, and any other answer counts as other. The label shows on the company, and on the posting when Nod can tell which one.

Nod applies only emails whose single **To** header names the linked account and is covered by the sender's checked signature, so a copy someone else received and forwarded to you doesn't count, even with your address added to it. A copy where you were only in **Cc** doesn't count either. Mail that reaches that account only through forwarding from another address is skipped too; the **Sources** tab counts it as sent to another address.

Each email is read once. An email Nod's safety check couldn't clear, or that the small model couldn't label, isn't counted as read, so the next run reads it again. Each run checks and labels at most 20 emails from companies; the rest wait for the next run. An email Gmail returns that Nod can't read, such as one too large, is skipped and counted on the **Sources** tab.

### Replies and pings

On Telegram or WhatsApp, in the chat where you last wrote to Nod, you get one message for each accept (with your referral message), each reply on LinkedIn, and each email from a company, saying what it was. You open and answer the email or the LinkedIn message yourself.

## Follow-ups

When someone you asked for a referral hasn't replied after 3 days (change **Follow up after days without a reply** on the **Profile** tab), **Follow-up due** shows on them, on their company and in the Job radar. The same happens 3 days after a reply that led to nothing. It comes due once for your request and once for their reply, and not at a company where someone already referred you. Nod also reminds you on Telegram or WhatsApp, between 9:00 and 21:00, outside your quiet hours and at most once a day, with everyone who is due, after it has read your latest job mail. After you follow up on LinkedIn, select **Followed up**, or **Dismiss** if you won't. Nod has no follow-up template: write it yourself, or ask Nod in chat for a draft based on your referral message.

## The weekly report

Once you asked someone for a referral, Nod offers the **Weekly job report** once, in chat or in a Job radar message: every Sunday evening it updates a [living page](/use/pages/) in **Artifacts**, **Job search weekly**, and sends you a short summary. The page shows:

- this week's invites, accepts, requests, replies, referrals, applications and replies from companies;
- interviews, applications with their outcome, and follow-ups due;
- what leads to replies: everyone you invited so far, by how far they got, with each step's rate, overall and by template version, message language and company.

Nod makes the page from your records, so its numbers are counted, not estimated.

## Who can change job records

| Change                                              | Who                                                                                                 |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Anything on the Jobs page                           | You. Your own edits need no check                                                                   |
| A CV's text, the profile, adding a CV, the main CV  | Nod, only in work that started from your message, such as the CV conversion or a task you asked for |
| The PDF of a Word CV                                | Nod, in work you started or in a schedule                                                           |
| Invite limits, no-luck days, waves and apply limits | Nod, only when your words ask for exactly that change; otherwise it asks you to approve it          |
| Adding postings, their scores and their status      | Nod, in work you started or in a schedule. A schedule changes the status of new postings only       |
| A posting applied, and its tailored CV              | You, with **I applied**. Nod, in work you started or in that company's own apply task               |
| Telegram channels, careers pages, scanner switches  | Nod, only in work that started from your message                                                    |
| People you invited and their status                 | Nod, only in work that started from your message. A browser helper you paired                       |
| Referral messages                                   | Nod makes one when someone accepts. Nod in chat, only in work that started from your message        |
| No luck, apply here                                 | You, on the Jobs page or through a browser helper you paired                                        |
| Starting an apply task by itself                    | Nod's server, never a chat or a tool, within the apply limits                                       |

These records are your own private data, so most changes skip the [trust check](/trust/). Invite limits, no-luck days, waves and apply limits go through it like Nod's other settings, because they decide how much Nod does on its own later. On a careers site, signing in, uploading, selecting and submitting go through the trust check. Typing into a field doesn't, as anywhere in Nod, but in an apply task Nod asks you about each new site before it enters anything there: see [What Nod does](#what-nod-does).

## What stays private

- Your CVs, profile and templates are saved in Nod's database on your computer, never in the code or on GitHub.
- Nod copies them as files into its workspace, under `shared/career-ops`, so career-ops can read them. Nod rewrites a file when its record changes and removes it when it no longer applies, for example when the main CV has no text yet.
- career-ops runs only scripts that don't call a model. Nod's model keys never enter the workspace. Its scans run without the options that open posting pages in a browser. Your target roles and country go to career-ops' own server only while [the career-ops Map](#the-career-ops-map) is on.
- Your postings, channels and switches are saved in Nod's database too. Nod's server reads Telegram channels and [job-alert emails](#job-alert-emails) itself. From an alert it keeps only each job's title, company, place, link and date, and the email's ID so that it isn't read twice; the conversation gets only counts. The links in alerts are saved, never opened to import them.
- People you invited are saved in Nod's database with their name, headline, company, status and profile link. Their profile and message links are only shown for you to open; nothing Nod runs opens or fetches them, or contacts LinkedIn.
- To show whether one of your rules lets Nod apply by itself, Nod sends your rules to your small model once each time they change, and keeps only the answer.
- To tailor a referral message, Nod sends your small model your filled-in message, your language-by-country rule when you haven't chosen the person's language, and the person's name, headline and company, and nothing else. The message Nod sends you about an accept goes only to you.
- Job mail is read only in the Gmail account you chose, and only LinkedIn's accept and message emails and emails from companies you applied to or contacted. Nod's server reads them through your Gmail connection; the conversation gets only who matched, their status and the names it couldn't match. Of an accept it couldn't match, Nod keeps only the name and the date, until you choose the person or dismiss it, and for at most 30 days. To label a company's email, Nod sends your small model the company's name, the sender's name and domain, the subject and up to 4,000 characters of the email's text, as data, and keeps only the label.
- The weekly report page is private to you, in **Artifacts**.
- A paired browser helper's key works only for its own requests to Nod on this computer, never for the rest of Nod.
- A tailored CV and its answer sheet stay in Nod's database and workspace. Nod enters them only on a site you approved for that company, when it first asked **Apply at** _company_ **on** _site_**?**, or sends them to you when you finish in your own browser. Uploading the CV also goes through the trust check like any other upload. career-ops builds the answer sheet's form fields from your profile in the workspace, without opening a page or sending anything.
- The job search doesn't need LinkedIn: jobs come from scans, Telegram channels, alert emails, links you share and company career pages. To make sure Nod never opens a website, add a rule in chat, such as "Never open linkedin.com, in the browser or with workspace scripts."
