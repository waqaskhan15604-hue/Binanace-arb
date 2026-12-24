import crypto from "node:crypto";

const BASE = "https://api.binance.com";
const FEE_RATE = Number(process.env.SPOT_TAKER_FEE ?? 0.001);
const SLIPPAGE_BUFFER = Number(process.env.SLIPPAGE_BUFFER ?? 0.0005);
const MIN_PROFIT_USD = Number(process.env.MIN_PROFIT_USD ?? 0.20);
const CAPITAL_USD = Number(process.env.CAPITAL_USD ?? 100);
const ASSETS = (process.env.ASSETS ?? "BTC,ETH,BNB,SOL,XRP,ADA,DOGE,TRX,LINK")
  .split(",").map(x => x.trim().toUpperCase()).filter(Boolean);

function sign(query, secret) {
  return crypto.createHmac("sha256", secret).update(query).digest("hex");
}
async function publicGet(path) {
  const r = await fetch(BASE + path, { cache: "no-store" });
  if (!r.ok) throw new Error(`Binance public API ${r.status}: ${await r.text()}`);
  return r.json();
}
async function convertQuote(fromAsset, toAsset, amount, apiKey, secret) {
  const params = new URLSearchParams({
    fromAsset, toAsset, fromAmount: String(amount), walletType: "SPOT",
    recvWindow: "5000", timestamp: String(Date.now())
  });
  const query = params.toString();
  const response = await fetch(`${BASE}/sapi/v1/convert/getQuote?${query}&signature=${sign(query, secret)}`, {
    method: "POST",
    headers: { "X-MBX-APIKEY": apiKey, "Content-Type": "application/x-www-form-urlencoded" },
    cache: "no-store"
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.msg || `Convert quote error ${response.status}`);
  return data;
}
function consumeBids(bids, quantity) {
  let remaining = quantity, received = 0;
  for (const [p, q] of bids) {
    const take = Math.min(remaining, Number(q));
    received += take * Number(p);
    remaining -= take;
    if (remaining <= 1e-12) break;
  }
  return { received, filled: remaining <= 1e-10 };
}
function consumeAsks(asks, quoteAmount) {
  let remaining = quoteAmount, acquired = 0, spent = 0;
  for (const [p, q] of asks) {
    const price = Number(p), levelCost = price * Number(q);
    const takeCost = Math.min(remaining, levelCost);
    acquired += takeCost / price;
    spent += takeCost;
    remaining -= takeCost;
    if (remaining <= 1e-8) break;
  }
  return { acquired, spent, filled: remaining <= 1e-6 };
}
function round(n) { return Number(Number(n).toFixed(6)); }
function makeOpportunity(asset, route, gross, fees, slippage, details) {
  const net = gross - fees - slippage;
  return {
    asset, route, inputUsd: CAPITAL_USD, grossProfitUsd: round(gross),
    estimatedFeesUsd: round(fees), estimatedSlippageUsd: round(slippage),
    netProfitUsd: round(net), netProfitPct: round(net / CAPITAL_USD * 100), details
  };
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const apiKey = process.env.BINANCE_API_KEY;
  const secret = process.env.BINANCE_API_SECRET;
  if (!apiKey || !secret) return res.status(200).json({
    status: "setup_required", capitalUsd: CAPITAL_USD, minProfitUsd: MIN_PROFIT_USD,
    opportunities: [], checked: 0,
    message: "Add BINANCE_API_KEY and BINANCE_API_SECRET in Vercel Environment Variables. Convert quote requests require a signed Binance account request. No orders are placed."
  });

  try {
    const results = await Promise.all(ASSETS.map(async asset => {
      const symbol = asset + "USDT";
      try {
        const [book, infoData] = await Promise.all([
          publicGet(`/api/v3/depth?symbol=${symbol}&limit=100`),
          publicGet(`/api/v3/exchangeInfo?symbol=${symbol}`)
        ]);
        const info = infoData.symbols?.[0];
        if (!info || info.status !== "TRADING") return [];
        const out = [];

        // Route A: Convert USDT to coin, then sell the coin into Spot bids.
        const convertBuy = await convertQuote("USDT", asset, CAPITAL_USD, apiKey, secret);
        const coinFromConvert = Number(convertBuy.toAmount);
        const sellA = consumeBids(book.bids || [], coinFromConvert);
        if (sellA.filled && coinFromConvert > 0) {
          const fees = sellA.received * FEE_RATE;
          const slippage = CAPITAL_USD * SLIPPAGE_BUFFER;
          out.push(makeOpportunity(
            asset, `Convert USDT → ${asset} → Spot sell ${asset}/USDT`,
            sellA.received - CAPITAL_USD, fees, slippage,
            { convertRate: convertBuy.ratio ?? null, convertOutput: round(coinFromConvert),
              spotAverageSell: round(sellA.received / coinFromConvert), spotDepthFilled: true }
          ));
        }

        // Route B: Buy coin on Spot, then convert the acquired coin back to USDT.
        const buyB = consumeAsks(book.asks || [], CAPITAL_USD);
        if (buyB.filled && buyB.acquired > 0) {
          const quoteSell = await convertQuote(asset, "USDT", buyB.acquired, apiKey, secret);
          const proceeds = Number(quoteSell.toAmount);
          const fees = CAPITAL_USD * FEE_RATE;
          const slippage = CAPITAL_USD * SLIPPAGE_BUFFER;
          out.push(makeOpportunity(
            asset, `Spot buy ${asset}/USDT → Convert ${asset} → USDT`,
            proceeds - CAPITAL_USD, fees, slippage,
            { spotAverageBuy: round(buyB.spent / buyB.acquired), spotCoinAcquired: round(buyB.acquired),
              convertOutputUsd: round(proceeds), spotDepthFilled: true }
          ));
        }
        return out;
      } catch (e) {
        return [{ asset, error: e.message }];
      }
    }));

    const all = results.flat();
    const errors = all.filter(x => x.error);
    const opportunities = all.filter(x => Number.isFinite(x.netProfitUsd) && x.netProfitUsd >= MIN_PROFIT_USD)
      .sort((a, b) => b.netProfitUsd - a.netProfitUsd);
    return res.status(200).json({
      status: "ok", mode: "paper_only", capitalUsd: CAPITAL_USD,
      minProfitUsd: MIN_PROFIT_USD, spotTakerFee: FEE_RATE,
      slippageBuffer: SLIPPAGE_BUFFER, checked: ASSETS.length,
      generatedAt: new Date().toISOString(), opportunities, errors: errors.slice(0, 8),
      note: "Estimates only. Convert quotes expire and order-book depth can change. No quote is accepted and no order is placed."
    });
  } catch (e) {
    return res.status(502).json({ status: "error", error: e.message });
  }
}