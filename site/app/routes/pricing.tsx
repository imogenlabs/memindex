import { Link } from "react-router";

import { PageHeader, Section } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { canonicalFor, pageMeta } from "@/lib/seo";

const PLANS = [
  {
    name: "Lite",
    price: 30,
    blurb: "For one person who wants their agent's memory looked after.",
    note: "Starts with a 30-day free trial.",
  },
  {
    name: "Pro",
    price: 70,
    blurb: "For heavier daily use across several projects.",
    note: "Same features, more room.",
  },
  {
    name: "Max",
    price: 100,
    blurb: "For the most use, on every machine you work from.",
    note: "Same features, the most room.",
  },
];

const HOSTED = [
  "We write your notes on our server, with our model",
  "Your notes stay in step across all your machines",
  "Search them from any MCP client with one private link",
  "Your data kept apart from every other customer",
];

const FAQ = [
  {
    q: "Is MemIndex free?",
    a: "Yes. The software is free and open under the Apache 2.0 license. You can run all of it on your own machine and never pay anything. You only pay if you want us to run it for you.",
  },
  {
    q: "What do I get by paying?",
    a: "We run the memory for you. Our server writes the notes with our model, keeps them in step across every machine you use, and lets any MCP client search them through one private link.",
  },
  {
    q: "How does the free trial work?",
    a: "Lite starts with 30 days free. You can use all of hosting during that time and decide afterwards whether to keep it.",
  },
  {
    q: "What is the difference between the plans?",
    a: "They do the same things. Pro and Max are for heavier use and include more room. The exact amount each plan includes will be listed here when sign-up opens.",
  },
  {
    q: "Can another customer see my notes?",
    a: "No. Every request to the server carries your own key, and the server only answers with data that belongs to that key's account. We test this on every part of the server before each change ships.",
  },
  {
    q: "Can I delete my notes?",
    a: "Yes. You can delete a single note, or everything for a project, whenever you want.",
  },
  {
    q: "Which agents does it work with?",
    a: "Claude Code and Codex. With hosting, any tool that speaks MCP can also search your notes.",
  },
  {
    q: "Can I sign up today?",
    a: "Not yet. Hosting opens soon, and this page will say so when it does. You can read how it works in the meantime.",
  },
];

export function meta() {
  const url = canonicalFor("/pricing");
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
          url,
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
      <PageHeader title="Free to run yourself. Hosting if you want it.">
        <p>
          The software costs nothing. If you would rather not run it, we run it for you, for a flat monthly price.
        </p>
      </PageHeader>

      <section className="mx-auto max-w-5xl px-4 pb-16 sm:px-6">
        <Card className="mb-6">
          <CardContent className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Self-hosted</p>
              <p className="mt-1 text-3xl font-semibold">Free</p>
              <p className="mt-2 max-w-md text-muted-foreground">
                The whole product, on your own machine. Your notes never leave it. Open source under Apache 2.0.
              </p>
            </div>
            <Button asChild variant="outline">
              <Link to="/self-host">How self-hosting works</Link>
            </Button>
          </CardContent>
        </Card>

        <div className="grid gap-6 md:grid-cols-3">
          {PLANS.map((plan) => (
            <Card key={plan.name}>
              <CardHeader>
                <CardTitle className="text-lg">{plan.name}</CardTitle>
                <CardDescription>{plan.blurb}</CardDescription>
              </CardHeader>
              <CardContent className="flex-1">
                <p>
                  <span className="text-4xl font-semibold">${plan.price}</span>
                  <span className="text-muted-foreground"> a month</span>
                </p>
                <p className="mt-2 text-sm text-muted-foreground">{plan.note}</p>
              </CardContent>
              <CardFooter>
                <Button variant="outline" className="w-full" disabled>
                  Opens soon
                </Button>
              </CardFooter>
            </Card>
          ))}
        </div>

        <div className="mt-10">
          <p className="font-medium">Every hosted plan includes</p>
          <ul className="mt-4 grid gap-3 text-muted-foreground sm:grid-cols-2">
            {HOSTED.map((item) => (
              <li key={item} className="flex gap-3">
                <span aria-hidden="true" className="text-foreground">
                  —
                </span>
                {item}
              </li>
            ))}
          </ul>
          <p className="mt-6 text-sm text-muted-foreground">
            Hosting sign-up is not open yet.{" "}
            <Link to="/hosting" className="prose-link">
              Read how hosting works
            </Link>
          </p>
        </div>
      </section>

      <Section title="Questions">
        <dl className="grid gap-x-12 gap-y-8 md:grid-cols-2">
          {FAQ.map((item) => (
            <div key={item.q}>
              <dt className="font-medium">{item.q}</dt>
              <dd className="mt-2 leading-relaxed text-muted-foreground">{item.a}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}
