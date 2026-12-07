"use client";

import Link from "next/link";
import { ArrowRight, Cpu, Database, ListChecks, Receipt, Scales, SealCheck } from "@phosphor-icons/react";

// The studio's landing band: a gradient hero, then a dark strip that follows a campaign from brief
// to receipt. Keep the claims here to what the receipt proves: the publisher's rule ran on the
// measured checks, not that every claim is true.

const STEPS = [
  { name: "Evidence agent", role: "Zetaris, World Model, H-MEM", stat: "Reads", detail: "Reads the brand's sources and past campaigns. Code accepts a decision only if its evidence holds.", Icon: Database, tone: "teal" },
  { name: "Claim checks", role: "Quotes, numbers, a second model", stat: "Checks", detail: "Every claim needs a quote from a source, and its numbers have to match that quote.", Icon: ListChecks, tone: "violet" },
  { name: "Publisher's rule", role: "Set once per publisher", stat: "Limits", detail: "How many unsupported, conflicting or time-sensitive claims it tolerates; which sources it wants.", Icon: Scales, tone: "rose" },
  { name: "TapeOut circuit", role: "On X Layer", stat: "Decides", detail: "Runs once per check and answers publish, repair, strip or hold. A third failure holds it for good.", Icon: Cpu, tone: "lime" },
  { name: "Public receipt", role: "X Layer DeWEB", stat: "Proof", detail: "Claims, quotes, every check and decision, and a SHA-256 of each post. Anyone can check it.", Icon: Receipt, tone: "amber" }
] as const;

export function HomeHero() {
  return (
    <>
      <section className="hero-band" aria-labelledby="hero-title">
        <div className="hero-glow" aria-hidden="true" />
        <div className="hero-inner">
          <p className="hero-kicker">— Content you can audit</p>
          <h1 id="hero-title" className="hero-title">
            <span className="hero-mark" aria-hidden="true" />
            Content <em>Engine</em>
          </h1>
          <p className="hero-lede">
            Give Flusso a website and a goal. It writes the campaign and backs each claim with a quote from a source. Then the
            publisher&apos;s own rule, running as a TapeOut circuit on X Layer, decides what ships: publish, repair, strip or hold.
            Approved campaigns get a public receipt you can check against the chain.
          </p>
          <div className="hero-actions">
            <button
              type="button"
              className="pill-btn pill-dark"
              onClick={() => document.getElementById("workbench")?.scrollIntoView({ behavior: "smooth" })}
            >
              Start a campaign <ArrowRight size={18} weight="bold" />
            </button>
            <Link className="hero-link" href="/verify">Check a receipt</Link>
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <span className="hero-rain r1" /><span className="hero-rain r2" /><span className="hero-rain r3" />
          <span className="hero-rain r4" /><span className="hero-rain r5" /><span className="hero-rain r6" />
          <span className="hero-tag">Verified</span>
          <div className="hero-seal"><SealCheck size={64} weight="fill" /></div>
        </div>
      </section>

      <section className="engine-band" aria-labelledby="engine-title">
        <div className="engine-band-head">
          <h2 id="engine-title">From Brief to Receipt</h2>
          <p className="engine-band-note">A receipt proves the rule ran on these checks. It doesn&apos;t prove every claim is true.</p>
        </div>
        <ol className="engine-row">
          {STEPS.map(({ name, role, stat, detail, Icon, tone }, index) => (
            <li key={name} className={"engine-tile tone-" + tone + (index === 3 ? " featured" : "")}>
              <div className="engine-tile-top">
                <span className="engine-icon"><Icon size={20} weight="fill" /></span>
                <span className="engine-stat">{stat}</span>
              </div>
              <strong>{name}</strong>
              <span className="engine-role">{role}</span>
              <span className="engine-detail">{detail}</span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
