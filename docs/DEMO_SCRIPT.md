# Demo script (≈3 minutes)

Everything in demo mode is fictional and labelled: simulated clock, simulated Notion, simulated calendar,
scripted transcripts and a rule-based "Demo AI". Say so on camera.

**Setup:** `npm run dev`, then `npm run simulate` (official Even Hub simulator) and open `http://localhost:5173` in a browser for the companion. In the simulator choose **Try the demo** (or in the browser click *Try the demo*; to share one demo user between both, start it on the glasses and pair the browser from Settings → Open on another device).

1. **Morning – start an idea (glasses).** Ideas → New idea → tap (name: "Workshop assistant") → Add a thought → tap to stop.
   *Say:* "I'm making coffee and thinking about my workshop problem. I just speak; the thought is saved immediately."
   Show "Saved – transcribing…" → "Saved to simulated Notion (demo)".
2. **Afternoon – keep thinking.** Companion → *Controls* (in the demo banner) → Simulated clock → *afternoon*. Glasses: Workshop assistant → Add a thought.
   The line says "I've decided to group repeated chat issues… When should an alert actually interrupt me?"
3. **Evening – where did I leave off?** Clock → *evening*. Glasses: Workshop assistant → Where did I leave off?
   Card: **To do:** group repeated chat issues · **Open:** when should an alert interrupt · **Latest:** …
   *Point out:* the morning "maybe alert every time" is also listed under Actionable items, quoted from your own words; AI suggestions never are unless you add them.
4. **Challenge.** Glasses: Challenge this → "Repeated messages may cause alert overload. Consider grouping similar reports." → **Save as candidate** → "Saved as a candidate (still a suggestion, not a decision)."
5. **Companion – the evolving idea.** Open the thread: resume card, current understanding with earlier versions, decisions with the user's own quote, open question, AI suggestion marked *Saved as candidate*, capture history oldest-first, and the **Simulated Notion page** preview (sections + chronological captures).
6. **Journal.** Clock → *night*. Glasses: Journal shows today's calendar recap ("Workshop: Intro to APIs was scheduled at 11.", "Lunch with Anu was on your calendar at 1. Did that happen?" – note the cancelled meeting is skipped) → Record. Companion → Journal → today: cleaned entry, original transcript in a collapsible, saved status.
7. **Resilience (optional).** Demo → Failure drills → Simulate a Notion outage → record → "sync failed, retry available" → turn off → it catches up with one copy.

Fallback if anything misbehaves live: Demo → Story → *Run* buttons execute the same steps through the same APIs.
