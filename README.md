# Solana V0 LUT testing

This is a test script for interacting with Solana's Lookup Tables (LUTs). 
It demonstrates how to create a LUT, add addresses to it, and use it in a transaction.

It will send 50 transfers from a funded wallet to newly generated wallets, using a LUT to optimize the transaction size.

The account I've been testing against is [`F5o73SjrXUcVRgDVwf7YXpmz2HUZrmRH3PzPhp1Aa59M`](https://explorer.solana.com/address/F5o73SjrXUcVRgDVwf7YXpmz2HUZrmRH3PzPhp1Aa59M?cluster=devnet)

## Running the script

I'm using `bun` to run this so that I don't have to deal with typescript setups.

Copy the `.env.example` to `.env` and fill in your private/secret key in base64 format.

Then run:
```bash
bun i
bun index.ts
```
