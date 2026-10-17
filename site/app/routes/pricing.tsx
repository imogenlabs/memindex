import { Link } from "react-router";
import { EpisodeVideo } from "@/components/episode-video";
import { CHECKOUT } from "@/lib/checkout";
import { CLOUD_EPISODE, videoObject } from "@/lib/episodes";
import { pageMeta } from "@/lib/seo";

const PLANS = [
  {
    name: "Lite",
    price: 30,
    blurb: "For one person’s daily work.",
    allowance: "1×",
    usage: "Included monthly usage",
    note: "Hosted note-writing pauses when the month’s usage is used. No surprise charges.",
    cta: "Start your free trial",
    checkout: CHECKOUT.lite,
  },
  {
    name: "Pro",
    price: 70,
    blurb: "More room for your daily work.",
    allowance: "2.5×",
    usage: "Lite’s included usage",
    note: "Hosted note-writing pauses when the month’s usage is used. No surprise charges.",
    cta: "Choose Pro",
    checkout: CHECKOUT.pro,
  },
  {
    name: "Max",
    price: 100,
    blurb: "For the work that keeps going.",
    allowance: "5×",
    usage: "Lite’s included usage",
    note: "Keeps going beyond your allowance. Extra usage is billed at cost.",
    cta: "Choose Max",
    checkout: CHECKOUT.max,
  },
];

const HOSTED = [
  [
    "Notes, taken care of",
    "We write your notes on our server with a model chosen and tested for accuracy.",
  ],
  [
    "Every machine, in step",
    "Your memory stays in step across your machines within about a minute.",
  ],
  [
    "Your tools, one memory",
    "Any MCP client can search with one private link. Claude Cowork gets the same memory as your coding agents.",
  ],
  [
    "Your own space",
    "Each customer’s data is kept apart, tested on every change and backed up every night.",
  ],
];

const FAQ = [
  {
    q: "Is MemIndex free?",
    a: "Yes. MemIndex is free and open source under Apache 2.0. Install it with one line for persistent memory on your own machine. Hosting is the paid service: we write your notes, keep memory in step across your machines and make it searchable from your MCP clients and Claude Cowork.",
  },
  {
    q: "What does the trial include?",
    a: "Lite starts with 30 days free, then costs $30 a month. It is designed for one person’s daily work and includes all the hosting features: note-writing on our server, memory across your machines, MCP search, Claude Cowork access and nightly backups.",
  },
  {
    q: "What happens when I use my monthly allowance?",
    a: "Lite and Pro pause hosted note-writing when the month’s usage is used, with no surprise charges. Pro includes 2.5 times Lite’s usage. Max includes 5 times Lite’s usage and continues beyond that allowance, with extra usage billed at cost.",
  },
  {
    q: "Which agents can use it?",
    a: "MemIndex works with Claude Code, Codex, Hermes Agent, Copilot CLI, Cursor, Windsurf, Antigravity, Kimi, OpenCode, Pi, OpenClaw, Grok and more. With hosting, any MCP client can search your memory using one private link, and Claude Cowork sessions get the same memory as your coding agents.",
  },
  {
    q: "Who can see my notes?",
    a: "Each customer’s data is kept apart, and we test that separation on every change. Private tags let you keep things out of memory. You can delete a note or an entire project whenever you want.",
  },
  {
    q: "What happens after checkout?",
    a: "You receive an email with your key and one line to connect. Connect your agents and your memory travels with you across machines, into your MCP clients and into Claude Cowork.",
  },
];

export function meta() {
  return pageMeta({
    path: "/pricing",
    title: "Pricing: free to self-host, hosting from $30 | MemIndex",
    description:
      "MemIndex is free to run yourself. Hosting is $30, $70 or $100 a month, with a 30-day free trial on Lite. See what each plan includes.",
    jsonLd: [
      videoObject(CLOUD_EPISODE),
      ...PLANS.map((plan) => ({
        "@context": "https://schema.org",
        "@type": "Product",
        name: `MemIndex ${plan.name} hosting`,
        description: plan.blurb,
        brand: { "@type": "Brand", name: "MemIndex" },
        offers: {
          "@type": "Offer",
          url: plan.checkout,
          price: String(plan.price),
          priceCurrency: "USD",
          priceSpecification: {
            "@type": "UnitPriceSpecification",
            price: String(plan.price),
            priceCurrency: "USD",
            unitCode: "MON",
            referenceQuantity: {
              "@type": "QuantitativeValue",
              value: 1,
              unitCode: "MON",
            },
          },
        },
      })),
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: FAQ.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a },
        })),
      },
    ],
  });
}

export default function Pricing() {
  return (
    <div className="secondary-page pricing-page">
      <section className="container pricing-hero">
        <p className="eyebrow">Simple by design</p>
        <h1 className="display">
          Free software.
          <br />
          Thoughtful hosting.
        </h1>
        <p className="lead">
          MemIndex is free and open source. Choose hosting for notes we write,
          memory across your machines, and one less thing to look after.
        </p>
      </section>

      <section className="container pricing-plans" aria-label="Hosted plans">
        <div className="pricing-topline">
          <span>One memory, three sizes.</span>
          <span>All prices in USD. Billed monthly.</span>
        </div>
        <div className="pricing-with-story">
          <div className="pricing-grid">
          {PLANS.map((plan, index) => (
            <article
              className={`price-card price-card-${plan.name.toLowerCase()}`}
              key={plan.name}
            >
              <div className="plan-topline">
                <h2>{plan.name}</h2>
                {index === 0 && (
                  <span className="trial-badge">30 days free</span>
                )}
              </div>
              <p className="plan-description">{plan.blurb}</p>
              <p className="plan-price">
                <strong>${plan.price}</strong>
                <span>/ month</span>
              </p>
              <a
                className={`button ${index === 0 ? "button-primary" : "button-secondary"}`}
                href={plan.checkout}
              >
                {plan.cta}
                <span aria-hidden="true">↗</span>
              </a>
              <div className="usage-visual" aria-hidden="true">
                {Array.from({ length: 10 }, (_, i) => (
                  <span
                    className={i < [2, 5, 10][index] ? "filled" : ""}
                    key={i}
                  />
                ))}
              </div>
              <p className="plan-allowance">
                <strong>{plan.allowance}</strong>
                <span>{plan.usage}</span>
              </p>
              <p className="plan-note">{plan.note}</p>
            </article>
          ))}
          </div>
          <aside className="pricing-story" aria-labelledby="cloud-story-title">
            <h2 id="cloud-story-title">{CLOUD_EPISODE.title}</h2>
            <p>Same little page. One less nest to look after. Let Nib explain hosting in {CLOUD_EPISODE.durationSeconds} seconds.</p>
            <EpisodeVideo episode={CLOUD_EPISODE} />
            <Link className="text-link" to={`/how-it-works#${CLOUD_EPISODE.slug}`}>Read the cloud story</Link>
          </aside>
        </div>
        <p className="checkout-next">
          After checkout, you get an email with your key and one line to connect.
          Your coding agents and Claude Cowork can share the same memory.
        </p>
      </section>

      <section className="container section-space included-section">
        <div className="secondary-section-top">
          <div>
            <p className="eyebrow">Included in every plan</p>
            <h2 className="section-heading">
              Same memory.
              <br />
              Same care.
            </h2>
          </div>
          <Link to="/hosting" className="text-link">
            Meet your hosted memory <span aria-hidden="true">↗</span>
          </Link>
        </div>
        <div className="included-features">
          {HOSTED.map(([title, body]) => (
            <article key={title}>
              <span className="feature-check" aria-hidden="true">
                ✓
              </span>
              <h3>{title}</h3>
              <p>{body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="container">
        <div className="free-plan">
          <div className="free-plan-title">
            <span className="license-stamp">Apache 2.0</span>
            <h2>
              All yours.
              <br />
              Always free.
            </h2>
          </div>
          <div>
            <p>
              Persistent memory on your own machine, free and open source under
              Apache 2.0. MemIndex watches your agent work, writes short notes
              and brings the right ones back next session. Search by meaning,
              browse every session in the local viewer and choose what stays
              in memory. Install it with one line.
            </p>
            <Link to="/self-host" className="button button-secondary">
              Install MemIndex <span aria-hidden="true">↗</span>
            </Link>
            <p className="secondary-fine">
              Find your tools in our{" "}
              <Link to="/integrations" className="text-link">
                integrations
              </Link>{" "}
              or read the{" "}
              <a href="https://wiki.memindex.ai" className="text-link">
                Docs
              </a>
              .
            </p>
          </div>
        </div>
      </section>

      <section className="container section-space pricing-faq">
        <div>
          <p className="eyebrow">A few good questions</p>
          <h2 className="section-heading">
            The details,
            <br />
            in plain English.
          </h2>
          <p className="secondary-copy">
            Anything else? Write to{" "}
            <a href="mailto:hello@memindex.ai" className="text-link">
              hello@memindex.ai
            </a>
            .
          </p>
          <p className="secondary-fine">
            Our{" "}
            <Link to="/privacy" className="text-link">
              privacy policy
            </Link>{" "}
            and{" "}
            <Link to="/terms" className="text-link">
              terms
            </Link>{" "}
            explain how the service works.
          </p>
        </div>
        <div className="faq-list">
          {FAQ.map((item) => (
            <details key={item.q}>
              <summary>
                {item.q}
                <span aria-hidden="true">+</span>
              </summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
