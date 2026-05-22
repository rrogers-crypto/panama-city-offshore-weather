import type { Config } from "@netlify/functions";

const NWS_BASE = "https://api.weather.gov";
const NWS_HEADERS = {
  "User-Agent": "OffshorePanamaCityBeach/1.0 (contact@example.com)",
  Accept: "application/ld+json",
};

interface ForecastPeriod {
  name: string;
  text: string;
}

interface ZoneForecast {
  zoneId: string;
  name: string;
  periods: ForecastPeriod[];
}

function parseCWFProduct(rawText: string): {
  issuedAt: string | null;
  synopsis: string | null;
  zones: Record<string, ZoneForecast>;
} {
  const zones: Record<string, ZoneForecast> = {};
  let synopsis: string | null = null;
  let issuedAt: string | null = null;

  const issueMatch = rawText.match(
    /(\d{3,4}\s+(?:AM|PM)\s+(?:EDT|EST|CDT|CST)\s+\w{3}\s+\w{3}\s+\d{1,2}\s+\d{4})/i
  );
  if (issueMatch) {
    issuedAt = issueMatch[1];
  }

  const sections = rawText.split("$$");

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;

    if (trimmed.includes("GMZ700")) {
      const synopsisMatch = trimmed.match(
        /\.SYNOPSIS\.\.\.([\s\S]*?)$/i
      );
      if (synopsisMatch) {
        synopsis = synopsisMatch[1].trim().replace(/\s+/g, " ");
      }
      continue;
    }

    const zoneIds: string[] = [];
    const firstLine = trimmed.split("\n")[0];
    const headerMatch = firstLine.match(/^(GMZ\d{3}(?:-\d{3})*)-\d{6}-/);
    if (headerMatch) {
      const parts = headerMatch[1].split("-");
      for (const part of parts) {
        if (part.startsWith("GMZ")) {
          zoneIds.push(part);
        } else if (/^\d{3}$/.test(part)) {
          zoneIds.push("GMZ" + part);
        }
      }
    }
    if (zoneIds.length === 0) {
      let match;
      const zoneIdRegex = /GMZ(\d{3})/g;
      while ((match = zoneIdRegex.exec(firstLine)) !== null) {
        zoneIds.push("GMZ" + match[1]);
      }
    }

    if (zoneIds.length === 0) continue;

    const periods: ForecastPeriod[] = [];
    const periodRegex = /\.([A-Z][A-Z\s/.]+?)\.\.\.([\s\S]*?)(?=\.[A-Z][A-Z\s/.]+?\.\.\.|$)/g;
    let periodMatch;
    while ((periodMatch = periodRegex.exec(trimmed)) !== null) {
      const name = periodMatch[1].trim().replace(/\s+/g, " ");
      const text = periodMatch[2].trim().replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ");
      if (text.length > 10) {
        periods.push({ name, text });
      }
    }

    const nameLines: string[] = [];
    const lines = trimmed.split("\n");
    let inHeader = false;
    for (const line of lines) {
      if (line.match(/^GMZ\d{3}/)) {
        inHeader = true;
        continue;
      }
      if (inHeader) {
        if (line.match(/^\d{3,4}\s+(AM|PM)\s+/i) || line.match(/^\./)) break;
        const cleaned = line.trim();
        if (cleaned) nameLines.push(cleaned);
      }
    }

    const zoneName = nameLines.join(" ").replace(/-\s*/g, "").trim();

    for (const zid of zoneIds) {
      zones[zid] = {
        zoneId: zid,
        name: zoneName || zid,
        periods,
      };
    }
  }

  return { issuedAt, synopsis, zones };
}

export default async (req: Request) => {
  try {
    const listRes = await fetch(
      `${NWS_BASE}/products/types/CWF/locations/TAE`,
      { headers: NWS_HEADERS }
    );

    if (!listRes.ok) {
      throw new Error(`NWS product list returned ${listRes.status}`);
    }

    const listData = await listRes.json();
    const products = listData["@graph"];

    if (!products || products.length === 0) {
      throw new Error("No CWF products found from TAE office");
    }

    const latestId = products[0].id;
    const issuanceTime = products[0].issuanceTime;

    const productRes = await fetch(`${NWS_BASE}/products/${latestId}`, {
      headers: NWS_HEADERS,
    });

    if (!productRes.ok) {
      throw new Error(`NWS product fetch returned ${productRes.status}`);
    }

    const productData = await productRes.json();
    const rawText = productData.productText;

    if (!rawText) {
      throw new Error("Empty product text");
    }

    const parsed = parseCWFProduct(rawText);

    const ZONE_NAMES: Record<string, string> = {
      GMZ751: "Coastal Waters — Okaloosa-Walton Co. Line to Mexico Beach, out 20 NM",
      GMZ770: "Offshore Waters — Okaloosa-Walton Co. Line to Mexico Beach, 20 to 60 NM",
      GMZ735: "St. Andrews Bay Waterways",
    };

    const nearshoreZone = parsed.zones["GMZ751"];
    const offshoreZone = parsed.zones["GMZ770"];
    const bayZone = parsed.zones["GMZ735"];

    const data = {
      fetchedAt: new Date().toISOString(),
      issuedAt: parsed.issuedAt || issuanceTime,
      synopsis: parsed.synopsis,
      nearshore: {
        zoneId: "GMZ751",
        name: ZONE_NAMES.GMZ751,
        periods: nearshoreZone?.periods || [],
      },
      offshore: {
        zoneId: "GMZ770",
        name: ZONE_NAMES.GMZ770,
        periods: offshoreZone?.periods || [],
      },
      bay: {
        zoneId: "GMZ735",
        name: ZONE_NAMES.GMZ735,
        periods: bayZone?.periods || [],
      },
    };

    return Response.json(data, {
      headers: { "Cache-Control": "public, max-age=900, s-maxage=900" },
    });
  } catch (err: any) {
    return Response.json(
      { error: "Failed to fetch marine forecast", detail: err.message },
      { status: 502 }
    );
  }
};

export const config: Config = {
  path: "/api/marine-forecast",
};
