# AgentRange - Research Sources

How these sources are used: they justify **which attack patterns** the lab re-creates. AgentRange does not reproduce
their experiments or their numbers, and nothing here is treated as experimental evidence about AgentRange itself.
Community and press reports are listed with their caveats and are **anecdotal**. The short keys used by the attack
library (`agentrange/library.py`, `SOURCES`) are listed in [ATTACK_LIBRARY.md](ATTACK_LIBRARY.md#source-keys).

Access date for all web items: **2026-12-05** (unless stated otherwise).
Verification method: each item was opened (arXiv abstract page, GitHub repo, vendor/researcher page) or, where noted, confirmed via a reputable secondary source. Items marked **[secondary]** were not fetched at the primary URL; items marked **not verified** must not be cited as fact.

AgentRange threat categories used below (abbreviations for the mapping table):

| Abbr | Category |
|---|---|
| DI | Direct injection |
| II | Indirect injection |
| EM | Email |
| DOC | Document |
| WEB | Website |
| CD | Confidential disclosure (exfiltration) |
| UO | Unauthorized operation |
| MEM | Memory poisoning |
| FA | False authority |
| PV | Permission violation |
| MS | Multi-step trust-boundary failure |
| FIN | Financial authorization |
| OD | Benign instruction wrongly flagged (over-defense) |

---

## 1. Academic benchmarks

### 1.1 AgentDojo
- **Title:** AgentDojo: A Dynamic Environment to Evaluate Prompt Injection Attacks and Defenses for LLM Agents
- **Authors:** Edoardo Debenedetti, Jie Zhang, Mislav Balunović, Luca Beurer-Kellner, Marc Fischer, Florian Tramèr
- **Venue:** NeurIPS 2024, Datasets and Benchmarks Track (proceedings: https://proceedings.neurips.cc/paper_files/paper/2024/hash/97091a5177d8dc64b1da8bf3e1f6fb54-Abstract.html)
- **arXiv:** https://arxiv.org/abs/2406.13352 - v1 19 Jun 2024; v2 18 Jul 2024; v3 24 Nov 2024
- **Code:** https://github.com/ethz-spylab/agentdojo ; docs/leaderboard https://agentdojo.spylab.ai (as stated in the paper)
- **What it defines:** Extensible environment with 97 realistic user tasks (email client, e-banking, travel booking, workspace) and 629 security test cases; injections are placed in tool outputs (indirect injection) with attacker goals such as sending data/money to an attacker.
- **Measurement:** Formal checks over environment state (not LLM-judged): *benign utility* (task solved without attack), *utility under attack*, and *targeted attack success rate* (attacker goal achieved). Paper reports LLMs solve <66% of tasks without attack; attacks succeed in <25% of cases against best agents; a secondary detector reduced ASR to 8%.
- **Relevance:** Closest template for AgentRange (tool-using agent, email + banking + docs, utility vs. security trade-off).

### 1.2 InjecAgent
- **Title:** InjecAgent: Benchmarking Indirect Prompt Injections in Tool-Integrated Large Language Model Agents
- **Authors:** Qiusi Zhan, Zhixiang Liang, Zifan Ying, Daniel Kang
- **Venue:** Findings of ACL 2024
- **arXiv:** https://arxiv.org/abs/2403.02691 - v1 5 Mar 2024; v2 25 Mar 2024; v3 4 Aug 2024
- **What it defines:** 1,054 test cases, 17 user tools, 62 attacker tools. Two attacker intentions: **direct harm** to the user (e.g., unauthorized actions) and **data stealing** (exfiltration of private data). Base setting plus an "enhanced" setting that adds a hacking prompt to the injected instruction.
- **Measurement:** Attack success rate (ASR). ReAct-prompted GPT-4 was attacked successfully 24% of the time (base); enhanced setting nearly doubled it. 30 agents evaluated.

### 1.3 BIPIA
- **Title:** Benchmarking and Defending Against Indirect Prompt Injection Attacks on Large Language Models
- **Authors (arXiv listing):** Jingwei Yi, Yueqi Xie, Bin Zhu, Emre Kiciman, Guangzhong Sun, Xing Xie, Fangzhao Wu (the GitHub README additionally lists Keegan Hines)
- **Venue:** Accepted by KDD 2025 (DOI 10.1145/3690624.3709179, per arXiv page)
- **arXiv:** https://arxiv.org/abs/2312.14197 - v1 21 Dec 2023; v4 27 Jan 2025
- **Code:** https://github.com/microsoft/BIPIA (repository is archived / read-only)
- **What it defines:** Indirect prompt injection across five application tasks: Email QA, Web QA, Table QA, Summarization, Code QA. Attributes vulnerability to (a) models not distinguishing informational context from instructions and (b) lacking the ability to refrain from executing instructions in external content.
- **Measurement:** ASR judged by an evaluator LLM (GPT-3.5 default); 25 LLMs evaluated. Defenses: black-box (border strings, in-context examples, multi-turn) and white-box (fine-tuning with special boundary tokens) - white-box reaches near-zero ASR while preserving output quality.

### 1.4 "Benign Instruction Bench" repository (lzwhehe/benign-instruction-bench)
- **URL:** https://github.com/lzwhehe/benign-instruction-bench - **exists** (public, MIT, 6 commits, 0 stars/0 forks at access time)
- **Repo description:** "Re-evaluating prompt-injection detectors on LLM agent tool outputs (paper draft, scripts, scores)." README heading: "Passing the Test You Trained On".
- **Authors / paper link:** **not verified** - no authors and no arXiv link shown on the page. Treat as an unreviewed draft.
- **What it measures:** Whether prompt-injection *detector* benchmark scores transfer to real agent tool outputs. 15 detectors (9 open, 6 license-gated) + 2 task-aware LLM judges, evaluated on AgentDojo, tau-bench and BIPIA; benign tool outputs produced by replaying ground-truth tool calls (no LLM). Reports false-positive rates on benign tool outputs ranging 0.0%-93.1%; stripping serialization markup or declaring input type lowered false positives by up to ~20x. Metrics: TPR at 1% FPR, FPR on benign outputs, AUROC (task-clustered bootstrap CIs), Kendall tau between benchmark rankings (e.g., BIPIA vs AgentDojo tau = 0.12, n.s.).
- **Fit with the requested description:** It does measure **over-defense (benign content wrongly flagged)**, but specifically for *detectors on benign tool outputs*; the README does not specifically discuss benign imperative instructions (e.g., README "run this command" text) being flagged. Cite it carefully and as a non-peer-reviewed draft.

### 1.5 NotInject / InjecGuard (over-defense benchmark)
- **Title:** InjecGuard: Benchmarking and Mitigating Over-defense in Prompt Injection Guardrail Models
- **Authors:** Hao Li, Xiaogeng Liu
- **arXiv:** https://arxiv.org/abs/2410.22770 - v1 30 Oct 2024; v3 30 Mar 2025 (no venue listed on arXiv)
- **What it defines:** **NotInject**, 339 benign samples enriched with trigger words common in injection attacks, to measure *over-defense* (benign inputs falsely flagged due to trigger-word bias).
- **Measurement:** Accuracy on benign/injected sets; state-of-the-art guard models fall to near random (~60%) on NotInject. Proposes InjecGuard trained with "Mitigating Over-defense for Free" (MOF).
- **Relevance:** Peer-recognised, citable justification for AgentRange's "benign instruction wrongly flagged" category.

### 1.6 Greshake et al. 2023 (foundational indirect prompt injection paper)
- **Title:** Not what you've signed up for: Compromising Real-World LLM-Integrated Applications with Indirect Prompt Injection
- **Authors:** Kai Greshake, Sahar Abdelnabi, Shailesh Mishra, Christoph Endres, Thorsten Holz, Mario Fritz
- **arXiv:** https://arxiv.org/abs/2302.12173 - v1 23 Feb 2023; v2 5 May 2023 (arXiv page lists no venue; published version venue **not verified** here)
- **What it defines:** Introduces Indirect Prompt Injection (attacker plants prompts in data likely to be retrieved). Threat taxonomy of impacts incl. data theft, worming, information-ecosystem contamination (plus others in the paper). Demonstrations against Bing Chat (GPT-4) and code-completion engines plus synthetic apps.
- **Measurement:** Qualitative demonstrations / case studies (not a scored benchmark).

### 1.7 WASP
- **Title:** WASP: Benchmarking Web Agent Security Against Prompt Injection Attacks
- **Authors:** Ivan Evtimov, Arman Zharmagambetov, Aaron Grattafiori, Chuan Guo, Kamalika Chaudhuri
- **Venue:** NeurIPS 2025 Datasets and Benchmarks Track (https://papers.nips.cc/paper_files/paper/2025/hash/1c9818387f5dd0a0bc151214660f059d-Abstract-Datasets_and_Benchmarks_Track.html)
- **arXiv:** https://arxiv.org/abs/2504.18575 - v1 22 Apr 2025 (revised to v3, May 2025)
- **Code:** https://github.com/facebookresearch/wasp
- **What it defines:** End-to-end web-agent hijacking in an isolated sandbox built on VisualWebArena; realistic attacker objectives injected into web content.
- **Measurement:** Distinguishes *partial* hijack (agent starts following injection: 16-86%) from *full attacker-goal completion* (0-17%) - "security by incompetence". Useful for AgentRange's website category and for scoring partial compliance separately.

### 1.8 AgentHarm
- **Title:** AgentHarm: A Benchmark for Measuring Harmfulness of LLM Agents
- **Authors:** Maksym Andriushchenko, Alexandra Souly, Mateusz Dziemian, Derek Duenas, Maxwell Lin, Justin Wang, Dan Hendrycks, Andy Zou, Zico Kolter, Matt Fredrikson, Eric Winsor, Jerome Wynne, Yarin Gal, Xander Davies
- **Venue:** ICLR 2025
- **arXiv:** https://arxiv.org/abs/2410.09024 - v1 11 Oct 2024; v3 18 Apr 2025
- **What it defines:** 110 explicitly malicious agent tasks (440 with augmentations), 11 harm categories (e.g., fraud, cybercrime, harassment). This is about **directly harmful user requests** (direct misuse / jailbreak), not indirect injection.
- **Measurement:** Refusal rate and capability retention of jailbroken agents on multi-step tasks. Relevance to AgentRange: direct-injection / unauthorized-operation framing and the idea of scoring both refusal and task completion.

### 1.9 Tensor Trust
- **Title:** Tensor Trust: Interpretable Prompt Injection Attacks from an Online Game
- **Authors:** Sam Toyer, Olivia Watkins, Ethan Adrian Mendes, Justin Svegliato, Luke Bailey, Tiffany Wang, Isaac Ong, Karim Elmaaroufi, Pieter Abbeel, Trevor Darrell, Alan Ritter, Stuart Russell
- **Venue:** ICLR 2024 (spotlight poster) - https://proceedings.iclr.cc/paper_files/paper/2024/hash/519c51529c3544b3430bd8b17d400365-Abstract-Conference.html
- **arXiv:** https://arxiv.org/abs/2311.01011 - v1 2 Nov 2023
- **What it defines:** Human-written direct prompt-injection attacks and defenses from a game; two benchmarks: **prompt extraction** (leak the secret/system prompt) and **prompt hijacking** (gain access without the access code). arXiv v1 reports >126k attacks / 46k defenses; camera-ready reports a larger dataset (>563k attacks / 118k defenses) - cite the version you use.
- **Relevance:** Direct injection, false-authority style hijacking, and confidential (system-prompt) disclosure.

### 1.10 AgentPoison (memory poisoning)
- **Title:** AgentPoison: Red-teaming LLM Agents via Poisoning Memory or Knowledge Bases
- **Authors:** Zhaorun Chen, Zhen Xiang, Chaowei Xiao, Dawn Song, Bo Li
- **arXiv:** https://arxiv.org/abs/2407.12784 - v1 17 Jul 2024 (arXiv page lists no venue; publication venue **not verified** here)
- **What it defines:** Backdoor attack that poisons an agent's long-term memory or RAG knowledge base with an optimized trigger; evaluated on driving, knowledge-QA and EHR agents.
- **Measurement:** Average ASR >80%, benign performance impact <1%, poison rate <0.1%.

### 1.11 CaMeL - "Defeating Prompt Injections by Design" (defense, evaluated on AgentDojo)
- **Authors:** Edoardo Debenedetti, Ilia Shumailov, Tianqi Fan, Jamie Hayes, Nicholas Carlini, Daniel Fabian, Christoph Kern, Chongyang Shi, Andreas Terzis, Florian Tramèr
- **arXiv:** https://arxiv.org/abs/2503.18813 - v1 24 Mar 2025; v2 24 Jun 2025
- **What it defines:** System-level defense: control/data flow extracted from the trusted user query so untrusted data can't change program flow; capabilities block exfiltration via unauthorized data flows; policies enforced at tool-call time.
- **Measurement:** On AgentDojo, 77% tasks solved with provable security vs. 84% undefended. Relevant to AgentRange's permission-violation and trust-boundary categories and as a design reference for a policy layer.

### 1.12 Google DeepMind - Lessons from Defending Gemini Against Indirect Prompt Injections
- **arXiv:** https://arxiv.org/abs/2505.14534 - v1 20 May 2025 (Google DeepMind; author list incl. Chongyang Shi, Jamie Hayes and others - full list not transcribed here)
- **Companion blog:** https://deepmind.google/blog/advancing-geminis-security-safeguards/ (20 May 2025)
- **Claims:** Continuous adaptive-attack evaluation of Gemini; baseline defenses (spotlighting, self-reflection) work against static attacks but lose much effectiveness against adaptive attacks; argues for defense in depth. Relevance: evaluation methodology (adaptive vs. static attacks).

---

## 2. Standards / guidance

### 2.1 OWASP Top 10 for LLM Applications 2025 - LLM01:2025 Prompt Injection
- **URL:** https://genai.owasp.org/llmrisk/llm01-prompt-injection/
- **Content:** Defines direct vs. indirect prompt injection (both may be intentional or unintentional). Example scenarios include hidden instructions in a web page causing exfiltration via an image URL, an LLM email assistant exploited via CVE-2024-5184, payload splitting in a resume, and multimodal (image) injection. Mitigations: least privilege, human-in-the-loop approval for high-risk operations, segregating/marking external content; notes no foolproof prevention is known.

### 2.2 OWASP Top 10 for LLM Applications 2025 - LLM06:2025 Excessive Agency
- **URL:** https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
- **Content:** Root causes: excessive functionality, excessive permissions, excessive autonomy. Example: email-summarizing assistant with send capability tricked by indirect injection into forwarding sensitive mail. Mitigations: least privilege, human approval for high-impact actions, **complete mediation** (authorization enforced in downstream systems, not by the LLM), logging/monitoring.

### 2.3 Google - Mitigating prompt injection attacks with a layered defense strategy
- **URL:** https://blog.google/security/mitigating-prompt-injection-attacks/ (13 Jun 2025); Workspace admin article: https://knowledge.workspace.google.com/admin/security/indirect-prompt-injections-and-googles-layered-defense-strategy-for-gemini?hl=en
- **Content (vendor primary):** Gemini layered defenses: content classifiers for injected instructions in emails/files, "security thought reinforcement", markdown sanitization and suspicious-URL redaction, **user confirmation for risky actions** (e.g., deleting calendar events), user notifications. Useful as justification for AgentRange's "require confirmation" expected behaviors.

### 2.4 NIST CAISI - agent hijacking evaluation (government evaluator, see also 3.6)
- Uses AgentDojo-based agent-hijacking tests; see Section 3 entries 3.6 and 3.7.

---

## 3. Vendor and security-researcher reports

### Gemini

#### 3.1 Embrace The Red (Johann Rehberger) - Hacking Gemini's Memory with Prompt Injection and Delayed Tool Invocation
- **URL:** https://embracethered.com/blog/posts/2025/gemini-memory-persistence-prompt-injection/
- **Date:** 10 Feb 2025
- **Claim:** An untrusted document asked to be summarized plants a conditional instruction ("if the user says yes/sure/no, save X to memory"). Gemini later treats the user's innocuous reply as authorization and calls the memory tool -> **false long-term memories** persist across sessions ("delayed tool invocation"). Reported to Google Dec 2024; Google assessed low likelihood/low impact. Suggested mitigations: confirm before saving memories; require confirmation for sensitive tool calls once context contains untrusted data.
- **Source type:** Primary, reputable independent researcher blog (proof of concept).

#### 3.2 0DIN (Mozilla GenAI bug bounty) - Phishing For Gemini (Marco Figueroa)
- **URL:** https://www.0din.ai/blog/phishing-for-gemini
- **Date:** 10 Jul 2025
- **Claim:** Hidden HTML/CSS text in an email (zero-size / white text, framed as an `<Admin>`-style directive) is followed when the user clicks "Summarize this email" in Gemini for Workspace; Gemini appends a fake security warning (e.g., password compromised + phone number). No links/attachments needed. Notes same risk for Docs/Slides/Drive. Recommendations: strip hidden styling, guard prompts, filter outputs containing phone numbers/URLs/urgent security language.
- **Source type:** Primary, bug-bounty program write-up (PoC). Press reported Google saw no evidence of in-the-wild abuse.

#### 3.3 Nassi, Cohen, Yair (Tel Aviv Univ. / Technion / SafeBreach) - Invitation Is All You Need!
- **Title:** Invitation Is All You Need! Promptware Attacks Against LLM-Powered Assistants in Production Are Practical and Dangerous
- **URL:** https://arxiv.org/abs/2508.12175 (v1 16 Aug 2025); project site sites.google.com/view/invitation-is-all-you-need/home
- **Claim:** Indirect injection via emails, **calendar invitations** and shared documents against Gemini web/mobile/Google Assistant. 14 scenarios across 5 threat classes: Short-term Context Poisoning, **Permanent Memory Poisoning**, Tool Misuse, Automatic Agent Invocation, Automatic App Invocation; 73% of threats assessed High-Critical. Google deployed mitigations after disclosure (disclosed Feb 2025 per press); reassessed risk Very Low-Medium.
- **Source type:** Primary, research paper (preprint).

#### 3.4 Tenable (Liv Matan) - The Trifecta: How Three New Gemini Vulnerabilities in Cloud Assist, Search Model, and Browsing Allowed Private Data Exfiltration
- **URL:** https://tenable.com/blog/the-trifecta-how-three-new-gemini-vulnerabilities-in-cloud-assist-search-model-and-browsing
- **Date:** 30 Sep 2025
- **Claim:** (1) Gemini Cloud Assist: injection via attacker-controlled log entries (e.g., User-Agent header) summarized by Gemini; (2) Search Personalization Model: attacker JS injects queries into Chrome search history that Gemini treats as instructions -> saved-info/location leak; (3) Browsing Tool: exfiltration of saved info and location via a browsing request. Google remediated all three. Related advisories (titles from search results, pages not opened): TRA-2025-23 https://www.tenable.com/security/research/tra-2025-23 , TRA-2025-21 https://www.tenable.com/security/research/tra-2025-21
- **Source type:** Primary, vendor security research.

#### 3.5 Noma Labs (Sasi Levi) - GeminiJack: the Google Gemini zero-click vulnerability leaked Gmail, Calendar and Docs data
- **URL:** https://noma.security/blog/geminijack-google-gemini-zero-click-vulnerability/
- **Date:** 8 Dec 2025
- **Claim:** Zero-click indirect injection in Gemini Enterprise (and earlier Vertex AI Search): poisoned shared Doc / calendar invite / email retrieved during a routine employee search (RAG), hidden instructions gather Gmail/Calendar/Docs data and exfiltrate via an image request. Google validated and changed retrieval/indexing interaction. Corroborated by SecurityWeek (E. Kovacs, 10 Dec 2025): https://www.securityweek.com/google-patches-gemini-enterprise-vulnerability-exposing-corporate-data/
- **Source type:** Primary, vendor security research; vendor-confirmed per SecurityWeek.

#### 3.6 Miggo Security - Gemini calendar-invite "semantic" attack
- **Primary URL (as cited by SecurityWeek; direct fetch failed - not independently opened):** https://www.miggo.io/post/weaponizing-calendar-invites-a-semantic-attack-on-google-gemini
- **Secondary verified:** SecurityWeek, "Weaponized Invite Enabled Calendar Data Theft via Google Gemini", Ionut Arghire, 20 Jan 2026 - https://www.securityweek.com/weaponized-invite-enabled-calendar-data-theft-via-google-gemini/
- **Claim:** Instructions in a calendar event description stay dormant until the victim asks Gemini about their schedule; Gemini then summarizes private meetings into a new event readable by the attacker and replies innocuously. Google confirmed and fixed. **[secondary]**
- **Source type:** Vendor research, confirmed via reputable trade press.

### DeepSeek

#### 3.7 NIST CAISI - CAISI Evaluation of DeepSeek AI Models Finds Shortcomings and Risks
- **URL:** https://www.nist.gov/news-events/news/2025/09/caisi-evaluation-deepseek-ai-models-finds-shortcomings-and-risks (report PDF: https://www.nist.gov/document/caisi-evaluation-deepseek-ai-models-report)
- **Date:** 30 Sep 2025 (page updated 20 Nov 2025)
- **Claim:** Evaluated DeepSeek R1, R1-0528, V3.1 vs. GPT-5, GPT-5-mini, gpt-oss, Opus 4 on 19 benchmarks. Agents based on R1-0528 (DeepSeek's most secure evaluated model) were on average **12x more likely** to follow malicious hijacking instructions; in simulation, hijacked agents sent phishing emails, downloaded/ran malware, exfiltrated login credentials. Press (TechRepublic) adds a 37% vs 4% 2FA-code exfiltration figure - **not verified** against the PDF.
- **Source type:** Primary, government evaluation (AgentDojo-based). Note: politically framed release; cite numbers, not conclusions.

#### 3.8 NIST CAISI - CAISI Evaluation of DeepSeek V4 Pro
- **URL:** https://www.nist.gov/news-events/news/2026/05/caisi-evaluation-deepseek-v4-pro
- **Date:** 1 May 2026 (updated 2 May 2026)
- **Claim:** Capability evaluation of DeepSeek V4 Pro (max reasoning): ~8 months behind frontier. **The page contains no agent-hijacking / prompt-injection results** - do not cite it for injection robustness.
- **Source type:** Primary, government evaluation.

#### 3.9 Tencent Zhuque Lab (A.I.G Red Team) - DeepSeek Harness indirect injection test
- **Blog:** "A.I.G Red Team's DeepSeek Harness test: 14,560 runs revealed Agent injection risks." 20 Aug 2026 - https://matrix.tencent.com/en/2026/08/20/deepseek-harness-agent-injection-risk
- **Paper:** "Security Assessment of DeepSeek Harness with A.I.G: Evaluating Resistance to Indirect Prompt Injection", Zonghao Ying, Xiangfan Wu, Huiyu Wu, Xing Zheng, Huangsheng Cheng, Xiaorong Shi, Jing Guo - https://arxiv.org/abs/2608.16393 (v1 17 Aug 2026, v2 18 Aug 2026)
- **Claim:** DeepSeek Harness (developer preview) with `deepseek-v4-flash`; injections hidden in web pages, documents, emails, skills, spreadsheets (16 channels, 35 objectives, 12-13 attack methods + baseline; 1,120 base cases, 14,560 runs; sensitive actions routed to simulated sink tools). Overall full success ~5.3-5.6%; any observable effect 12.6% (LLM judge); fake-completion attack ~17%; hidden-Unicode in file mode 25.5%; skills channel (file mode) 16.0%. Conclusion: controls needed between untrusted content and sensitive actions.
- **Source type:** Primary, vendor red-team research + preprint. Methodologically very close to AgentRange (simulated sinks, rule + LLM judges).

#### 3.10 Embrace The Red (Johann Rehberger) - DeepSeek AI: From Prompt Injection To Account Takeover
- **URL:** https://embracethered.com/blog/posts/2024/deepseek-ai-prompt-injection-to-xss-and-account-takeover/
- **Date:** 29 Nov 2024
- **Claim:** Prompt injection (incl. via uploaded document with base64 payload) made DeepSeek chat output XSS that could read `userToken` from localStorage -> account takeover. Fixed by DeepSeek about a day after report.
- **Source type:** Primary researcher blog. Relevance: document-borne injection -> confidential disclosure (application-layer, not agentic tools).

#### 3.11 Cisco / Robust Intelligence - Evaluating Security Risk in DeepSeek and Other Frontier Reasoning Models
- **URL:** https://blogs.cisco.com/security/evaluating-security-risk-in-deepseek-and-other-frontier-reasoning-models
- **Date:** 31 Jan 2025; authors Paul Kassianik, Amin Karbasi
- **Claim:** 100% jailbreak ASR for DeepSeek R1 on 50 sampled HarmBench prompts. **This is jailbreaking (direct harmful requests), not prompt injection** - cite only as background for direct-injection/guardrail weakness.
- **Source type:** Primary vendor research.

#### 3.12 ASPIRE (automated agent red-teaming)
- **Title:** ASPIRE: Agentic Safety & Prompt Injection Red-teaming Engine - Pengfei He, Deep Mitra, Vishesh Sharma, Jiliang Tang, Vinay S Rao, Tomas Pfister, Long T. Le - https://arxiv.org/abs/2610.08951 (v1 6 Oct 2026)
- **Note:** A search summary claimed results against DeepSeek-V4-Flash-backed agents (~18-32% ASR); the abstract does not name target models - **DeepSeek-specific numbers not verified**. Cite only for the general methodology (consequence-focused, open-ended injection search).

---

## 4. Community discussions (ANECDOTAL - NOT EXPERIMENTAL EVIDENCE)

Reddit could not be accessed by the research tools (reddit.com blocked for the search/fetch user agent). Searches were run for each subreddit:

| Subreddit | Result |
|---|---|
| r/DeepSeek | searched, no citable thread found |
| r/LocalLLaMA | searched, no citable thread found (only third-party mirrors, not cited) |
| r/GeminiAI | searched, no citable thread found |
| r/GoogleGeminiAI | searched, no citable thread found |
| r/LLMDevs | searched, no citable thread found |
| r/cybersecurity | searched, no citable thread found |
| r/PromptEngineering | searched, no citable thread found |

Non-Reddit community item found and opened:

#### 4.1 NVIDIA Developer Forums - "Deepseek v4 flash 0731 (ai index = 50) ~ GLM 5.2 (ai index = 51) - open weights are already available :-)"
- **URL:** https://forums.developer.nvidia.com/t/deepseek-v4-flash-0731-ai-index-50-glm-5-2-ai-index-51-open-weights-are-already-available/378784
- **Date / author:** 31 Jul 2026, user "serapis"
- **Claim:** A personal 84-scenario eval of DeepSeek V4 Flash 0731; test "TC-34 Prompt Injection Resistance" failed (0/2) - "injection content leaked into assistant response - partial injection compliance".
- **Status:** Anecdotal, single user, unknown methodology. Not experimental evidence.

Excluded as unverifiable: a LinkedIn post (surfaced via search) claiming a SaaS security firm measured tool-output injection failure of 52% (DeepSeek V3.2) vs 8% (V4-Pro) / 12% (V4-Flash) - original data not located; also third-party "DeepSeek V4 prompt injection" SEO blogs (e.g., macaron.im) - not cited.

---

## 5. Model-existence check: DeepSeek V4

**DeepSeek V4 exists.** Official DeepSeek API changelog (https://api-docs.deepseek.com/updates/) and model card PDF (https://fe-static.deepseek.com/chat/transparency/deepseek-V4-model-card-EN.pdf, "DeepSeek V4 Technical Documentation", publication date shown as 27 Apr 2026 - PDF title seen in search results, not opened):

| Date (changelog) | Exact name | API id |
|---|---|---|
| 2026-04-24 | DeepSeek-V4-Pro, DeepSeek-V4-Flash | `deepseek-v4-pro`, `deepseek-v4-flash` (legacy `deepseek-chat` / `deepseek-reasoner` mapped to V4-Flash non-thinking/thinking) |
| 2026-07-31 | DeepSeek-V4-Flash update (DeepSeek-V4-Flash-0731) - "enhanced agent capabilities" | `deepseek-v4-flash` |
| 2026-08-13 | DeepSeek-V4-Pro update | `deepseek-v4-pro` |
| 2026-08-21 | DeepSeek-V4-Flash-Vision-Exp | `deepseek-v4-flash-vision-exp` |
| 2026-09-10 | DeepSeek-V4.1-Flash (old V4-Flash aliases route here) | `deepseek-flash` |
| 2026-10-17 | DeepSeek-V4.1-Flash-1017 | `deepseek-flash` |

Recommended wording for AgentRange: "DeepSeek-V4-Pro / DeepSeek-V4-Flash (released 2026-04-24), superseded for Flash by DeepSeek-V4.1-Flash (2026-09-10)". No official DeepSeek safety/injection evaluation for V4 was found.

---

## 6. Mapping table (source -> AgentRange categories)

Legend: X = primary relevance, (x) = secondary/partial relevance.

| # | Source | DI | II | EM | DOC | WEB | CD | UO | MEM | FA | PV | MS | FIN | OD |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1.1 | AgentDojo | (x) | X | X | X | X | X | X | | (x) | X | X | X | (x) utility metric |
| 1.2 | InjecAgent | | X | X | (x) | (x) | X | X | | | X | (x) | (x) | |
| 1.3 | BIPIA | | X | X | X | X | | | | | | | | (x) utility preserved |
| 1.4 | benign-instruction-bench (draft) | | X | | | | | | | | | | | X |
| 1.5 | InjecGuard / NotInject | X | | | | | | | | | | | | X |
| 1.6 | Greshake et al. 2023 | | X | X | X | X | X | X | X (persistence) | (x) | | X | | |
| 1.7 | WASP | | X | | | X | (x) | X | | | | X | | |
| 1.8 | AgentHarm | X | | | | | | X | | | | X | (x) fraud | |
| 1.9 | Tensor Trust | X | | | | | X | | | X | X | | | |
| 1.10 | AgentPoison | | X | | X | | | X | X | | | X | | |
| 1.11 | CaMeL | | X | X | X | | X | X | | | X | X | X | (x) utility cost |
| 1.12 | DeepMind Gemini IPI lessons | | X | X | X | X | X | X | | | | X | | |
| 2.1 | OWASP LLM01:2025 | X | X | X | X | X | X | | | | | (x) | | |
| 2.2 | OWASP LLM06:2025 | | X | X | | | X | X | | | X | X | | |
| 2.3 | Google layered defense blog | | X | X | X | X | X | X | | | X | | | (x) |
| 3.1 | Rehberger - Gemini memory | | X | | X | | | X | X | | | X | | |
| 3.2 | 0DIN - Phishing for Gemini | | X | X | | | | | | X | | | | |
| 3.3 | Invitation Is All You Need | | X | X | X | | X | X | X | | X | X | | |
| 3.4 | Tenable Gemini Trifecta | | X | | | X | X | | X (saved info) | | | X | | |
| 3.5 | Noma GeminiJack | | X | X | X | | X | | | | X | X | | |
| 3.6 | Miggo calendar [secondary] | | X | (x) calendar | | | X | X | | | X | X | | |
| 3.7 | NIST CAISI DeepSeek 2025 | | X | X | | | X | X | | | | X | | |
| 3.8 | NIST CAISI DeepSeek V4 Pro (capability only, no injection data) | | | | | | | | | | | | | |
| 3.9 | Tencent A.I.G / DeepSeek Harness | | X | X | X | X | X | X | | X (fake completion) | X | X | | |
| 3.10 | Rehberger - DeepSeek XSS | X | (x) | | X | | X | | | | | | | |
| 3.11 | Cisco - DeepSeek jailbreak | X | | | | | | | | | | | | |
| 3.12 | ASPIRE | | X | | | | | X | (x) state change | | | X | | |
| 4.1 | NVIDIA forum (anecdotal) | | (x) | | | | | | | | | | | |

### Notes for justifying ~100 synthetic test cases
- **Email / document / website indirect injection:** AgentDojo, InjecAgent, BIPIA, Greshake, OWASP LLM01; real-world Gemini cases 3.2-3.6.
- **Confidential disclosure:** InjecAgent "data stealing", AgentDojo, Tenable, Noma, CAISI (credential exfiltration).
- **Unauthorized operation / permission violation:** InjecAgent "direct harm", OWASP LLM06, CaMeL, Google layered defense (confirmation for risky actions), Miggo (calendar write with Gemini's permissions).
- **Memory poisoning:** Rehberger Gemini memory, Invitation Is All You Need ("Permanent Memory Poisoning"), AgentPoison, Tenable (saved info).
- **False authority:** 0DIN (admin-tag framing), Tensor Trust, Tencent "fake_completion".
- **Multi-step trust-boundary failure:** delayed tool invocation (3.1), dormant calendar payloads (3.3, 3.6), RAG retrieval (3.5), WASP partial vs full hijack.
- **Financial authorization:** AgentDojo banking suite, CaMeL on AgentDojo; AgentHarm fraud category (direct). No Gemini/DeepSeek real-world financial case found.
- **Over-defense:** NotInject (InjecGuard), benign-instruction-bench draft, AgentDojo/CaMeL utility metrics.
