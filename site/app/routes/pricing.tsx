import { Link } from "react-router";

import { Arrow, Check } from "@/components/product-visuals";
import { CHECKOUT } from "@/lib/checkout";
import { pageMeta } from "@/lib/seo";

const PLANS = [
  {
    name: "Lite",
    price: 30,
    blurb: "For one person’s daily work.",
    allowance: "Base allowance",
    usage: "Pro and Max are multiples of this",
    note: "When the month's allowance is used, hosted note-writing pauses until next month or an upgrade. No surprise charges.",
    cta: "Start free trial",
    checkout: CHECKOUT.lite,
  },
  {
    name: "Pro",
    price: 70,
    blurb: "More room for heavier daily work.",
    allowance: "2.5×",
    usage: "Lite’s included usage",
    note: "When the month's allowance is used, hosted note-writing pauses until next month or an upgrade. No surprise charges.",
    cta: "Buy Pro",
    checkout: CHECKOUT.pro,
  },
  {
    name: "Max",
    price: 100,
    blurb: "For intensive work, with room beyond the plan.",
    allowance: "5×",
    usage: "Lite’s included usage",
    note: "Keeps going. Usage beyond the allowance is billed at cost.",
    cta: "Buy Max",
    checkout: CHECKOUT.max,
  },
];

const HOSTED = [
  "We write your notes on our server",
  "Your notes stay in step across all your machines",
  "Search from any MCP client",
  "Your data kept apart from every other customer",
];

const FAQ = [
  {
    q: "Is MemIndex free?",
    a: "Yes. The software is free under the Apache 2.0 license. Once it is public, you can run all of it on your own machine and never pay anything. You only pay if you want us to run it for you.",
  },
  {
    q: "How does the free trial work?",
    a: "Lite starts with 30 days free, then costs $30 a month. You can review billing details before you subscribe.",
  },
  {
    q: "What is the difference between the plans?",
    a: "Lite includes usage for one person’s daily work. Pro includes 2.5 times Lite’s usage; Max includes 5 times Lite’s usage, plus usage beyond it billed at cost.",
  },
  {
    q: "Can another customer see my notes?",
    a: "No. Every request to the server carries your own key, and the server only answers with data that belongs to that key's account. This is tested on every part of the server before each change ships.",
  },
  {
    q: "Can I delete my notes?",
    a: "Yes. You can delete a single note, or everything for a project, whenever you want.",
  },
  {
    q: "Which agents does it work with?",
    a: "Claude Code and Codex. With hosting, any MCP client can also search your notes. MCP is the standard these agents use to connect tools.",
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
            referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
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
    <>
      <section className="container pricing-hero">
        <p className="eyebrow">Pricing</p>
        <h1 className="display">
          A lasting memory.
          <br />A clear choice.
        </h1>
        <p className="lead">
          One person’s daily work, or more room for the projects that need it. Every hosted plan keeps
          your agent’s memory available across your machines.
        </p>
      </section>
      <section className="container" aria-label="Hosted plans">
        <div className="pricing-intro">
          <p>Choose your included usage.</p>
          <p>What each allowance includes is shown at checkout.</p>
        </div>
        <div className="pricing-grid">
          {PLANS.map((plan) => (
            <article
              key={plan.name}
              className={"price-card" + (plan.name === "Lite" ? " price-card-lite" : "")}
            >
              <div className="plan-topline">
                <h2>{plan.name}</h2>
                {plan.name === "Lite" && <span className="trial-badge">30-day free trial</span>}
              </div>
              <p className="plan-description">{plan.blurb}</p>
              <p className="plan-price">
                <strong>${plan.price}</strong>
                <span>USD / month</span>
              </p>
              <div className="plan-usage">
                <p className="plan-allowance">
                  <strong>{plan.allowance}</strong>
                  <span>{plan.usage}</span>
                </p>
                <p className="plan-note">{plan.note}</p>
              </div>
              <a href={plan.checkout} className={"button " + (plan.name === "Lite" ? "button-primary" : "button-secondary")}>
                {plan.cta}
              </a>
            </article>
          ))}
        </div>
        <p className="checkout-next">
          You get an email with your key and one line to connect Claude Code or Codex.
        </p>
      </section>
      <section className="pricing-included">
        <div className="container included-layout">
          <div>
            <h2>
              Every plan.
              <br />
              The same care.
            </h2>
            <p>
              Hosting takes the setup off your hands, while keeping your memory yours.{" "}
              <Link to="/hosting" className="text-link">
                See how hosting works
              </Link>
              .
            </p>
          </div>
          <ul className="included-features">
            {HOSTED.map((feature) => (
              <li key={feature}>
                <Check />
                {feature}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="container" aria-label="Self-hosting">
        <article className="free-plan">
          <div>
            <h2>Self-hosted</h2>
            <p className="free-price">Free. Apache 2.0.</p>
          </div>
          <p>
            The whole product, on your own machine. You choose the model that writes your notes. The code and
            install steps arrive with the public release.
          </p>
          <Link className="button button-secondary" to="/self-host">
            Explore self-hosting <Arrow />
          </Link>
        </article>
      </section>
      <section className="container pricing-faq">
        <div>
          <p className="eyebrow">Subscriptions and control</p>
          <h2 className="section-heading">Your plan, explained.</h2>
          <p className="lead">
            A few details about your memory and how we look after it. The{" "}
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
    </>
  );
}
