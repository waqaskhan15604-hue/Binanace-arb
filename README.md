# Binanace-arb — ArbScope Convert Pro

Binance Convert-vs-Spot opportunity checker. It uses live Convert quotes and public Spot order-book depth to estimate profit before a trade.

## Safety
- Paper/research only: the code requests Convert quotes but NEVER calls `acceptQuote`.
- It never places Spot orders and has no withdrawal code.
- Convert quote requests require a signed Binance API request and the account API key may require the `TRADE` permission even though this app only requests quotes.
- Keep withdrawals disabled, restrict the API key by IP, and never put secrets in GitHub.
- A positive estimate is not guaranteed: quotes expire and order books can change.

## Deploy to Vercel
1. Import this GitHub repository into Vercel.
2. Add `BINANCE_API_KEY` and `BINANCE_API_SECRET` under Project Settings → Environment Variables.
3. Add the optional settings from `.env.example` if desired.
4. Redeploy after adding environment variables.
5. Open the deployment URL. The dashboard checks every 15 seconds.

## Local development
Install the Vercel CLI, then run `vercel dev`.

## Notes
The dashboard only displays routes above `MIN_PROFIT_USD`. Spot taker fee defaults to 0.10%; Convert's quoted rate already includes its pricing spread. The slippage buffer is an additional conservative reserve. This is an estimate, not a promise of executable profit.
