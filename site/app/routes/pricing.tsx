import { Link } from "react-router";
import { CHECKOUT } from "@/lib/checkout";
import { pageMeta } from "@/lib/seo";

const PLANS = [
  {
    name: "Lite",
    price: 30,
    blurb: "A good home for your daily work.",
    allowance: "1×",
    usage: "The starting allowance",
    note: "Note-writing pauses at your allowance until next month or an upgrade. No surprise charges.",
    cta: "Start your free trial",
    checkout: CHECKOUT.lite,
  },
  {
    name: "Pro",
    price: 70,
    blurb: "More room to get carried away.",
    allowance: "2.5×",
    usage: "Lite’s included usage",
    note: "Note-writing pauses at your allowance until next month or an upgrade. No surprise charges.",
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
    "We run the model that turns your agent’s work into useful memory.",
  ],
  [
    "Every machine, in step",
    "Pick up your notes on your laptop, desktop, and anywhere else you work.",
  ],
  [
    "A way back to the why",
    "Search your memory by meaning from any compatible MCP client.",
  ],
  [
    "Your own space",
    "Your account’s notes are kept apart from every other customer’s.",
  ],
];

const FAQ = [
  {
    q: "Is MemIndex free?",
    a: "Yes. The whole product is free under Apache 2.0. The code and install steps arrive with the public release. You only pay if you want us to run it for you.",
  },
  {
    q: "What does the trial include?",
    a: "Lite starts with 30 days free, then costs $30 a month. Check the allowance and billing details at checkout before you subscribe.",
  },
  {
    q: "How is usage measured?",
    a: "The exact included allowance is shown at checkout. Pro includes 2.5 times Lite’s usage, and Max includes 5 times Lite’s usage. Lite and Pro pause hosted note-writing when the allowance is used; Max continues with extra usage billed at cost.",
  },
  {
    q: "Which agents can use it?",
    a: "MemIndex captures work from Claude Code and Codex. With hosting, any compatible MCP client can search your memory. MCP is the standard these tools use to connect to services.",
  },
  {
    q: "Who can see my notes?",
    a: "Your key belongs to your account, and the server only returns that account’s data. Automated tests check that customers cannot access each other’s data on every server change.",
  },
  {
    q: "Can I delete my memory?",
    a: "Yes. Delete a single note, or everything for a project, whenever you want. Your notes belong to you.",
  },
];

export function meta() {
  return pageMeta({
    path: "/pricing",
    title: "Pricing: free to self-host, hosting from $30 | MemIndex",
    description:
      "MemIndex is free to run yourself. Hosting is $30, $70 or $100 a month, with a 30-day free trial on Lite. See what each plan includes.",
    jsonLd: [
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
          Run MemIndex yourself for free. Or give your agents a shared memory,
          with hosting we look after for you.
        </p>
      </section>

      <section className="container pricing-plans" aria-label="Hosted plans">
        <div className="pricing-topline">
          <span>One memory, three sizes.</span>
          <span>All prices in USD. Billed monthly.</span>
        </div>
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
        <p className="checkout-next">
          Exact included allowances are shown at checkout. After subscribing,
          you get an email with your key and one line to connect your agent.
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
              The whole product, on your own machine. You choose the model that
              writes your notes. The code and installation guide arrive with the
              public release.
            </p>
            <Link to="/self-host" className="button button-secondary">
              Explore self-hosting <span aria-hidden="true">↗</span>
            </Link>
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
            are drafts pending legal review.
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
