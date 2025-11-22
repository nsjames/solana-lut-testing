import "dotenv/config"
import web3, {Connection, Keypair} from '@solana/web3.js';
import fs from 'fs';

const connection:Connection = new web3.Connection(web3.clusterApiUrl("devnet"));

const waitForConfirmation = async (
    signature:string,
    blockhash?:string,
    lastValidBlockHeight?:number
): Promise<void> => {
    if(!blockhash || !lastValidBlockHeight) {
        const latestBlockHash = await connection.getLatestBlockhash();
        blockhash = latestBlockHash.blockhash;
        lastValidBlockHeight = latestBlockHash.lastValidBlockHeight;
    }

    await connection.confirmTransaction(
        {
            blockhash,
            lastValidBlockHeight,
            signature,
        },
        // confirmed isn't sufficient here,
        // we need finalized to ensure the LUT is usable
        "finalized",
    );
}

class TransactionManager {
    static async sendTransaction(
        name:string,
        instructions:web3.TransactionInstruction[],
        signer:Keypair,
        lut?:web3.AddressLookupTableAccount
    ): Promise<string> {
        try {
            const {blockhash, lastValidBlockHeight} = await connection.getLatestBlockhash();
            const messageV0 = new web3.TransactionMessage({
                payerKey: signer.publicKey,
                recentBlockhash: blockhash,
                instructions
            }).compileToV0Message(lut ? [lut] : undefined);

            const transaction = new web3.VersionedTransaction(messageV0);
            transaction.sign([signer]);

            // save signed transaction to file for later inspection
            fs.writeFileSync(
                `./transactions/${name}.txt`,
                transaction.serialize().toBase64()
            );

            const txid = await connection.sendTransaction(transaction);

            await waitForConfirmation(txid, blockhash, lastValidBlockHeight);

            return txid;
        } catch (error) {
            console.error("Error sending transaction:", error);
            throw error;
        }
    }
}

class LutManager {
    static async create(payer:Keypair): Promise<{lut:web3.PublicKey, txid:string}> {
        const slot = await connection.getSlot();

        const [lookupTableInst, lookupTableAddress] =
            web3.AddressLookupTableProgram.createLookupTable({
                authority: payer.publicKey,
                payer: payer.publicKey,
                recentSlot: slot - 1,
            });

        return await TransactionManager.sendTransaction(
            'lut_creation',
            [lookupTableInst],
            payer
        ).then((txid:string) => {
            return {
                lut: lookupTableAddress,
                txid
            };
        });
    }

    static async append(payer: Keypair, lookupTable:web3.PublicKey, addresses:web3.PublicKey[]): Promise<void> {
        console.log(`Adding ${addresses.length} addresses to LUT ${lookupTable.toBase58()}`);
        // we're still beholden to the ~30 address limit per tx due to total
        // transaction size limits while appending, so chunking it into groups of 20 to be safe
        const chunks = [];
        for (let i = 0; i < addresses.length; i += 20) {
            chunks.push(addresses.slice(i, i + 20));
        }

        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            console.log(`Appending chunk ${i + 1} of ${chunks.length} to LUT (${chunk!.length} addresses)`);
            await TransactionManager.sendTransaction(
                `lut_append_${i}`,
                [web3.AddressLookupTableProgram.extendLookupTable({
                    payer: payer.publicKey,
                    authority: payer.publicKey,
                    lookupTable,
                    addresses: chunk!,
                })],
                payer
            );
        }
    }

    static async get(address:web3.PublicKey): Promise<web3.AddressLookupTableAccount | null>  {
        return await connection.getAddressLookupTable(address).then((res) => res.value);
    }
}

const panic = (...args:any[]):never => {
    console.error(...args);
    process.exit(1);
}

(async () => {
    // I tried automatic the generation of a new keypair and faucet it here,
    // but there are severe rate-limits and per-IP airdrop limitations.
    // So instead, please set your SECRET_KEY env var as a base64 value
    // and faucet the address with https://faucet.solana.com/
    // -------------------------------------------------------------------
    // For testing I'm using: F5o73SjrXUcVRgDVwf7YXpmz2HUZrmRH3PzPhp1Aa59M
    // -------------------------------------------------------------------
    const payer:Keypair = Keypair.fromSecretKey(Buffer.from(process.env.SECRET_KEY!, 'base64'));
    console.log('Using payer:', payer.publicKey.toBase58());

    let lut: web3.PublicKey|null = null;

    // Create LUT
    {
        try {
            const {lut: createdLut, txid} = await LutManager.create(payer);
            lut = createdLut;
            console.log("Created LUT:", lut.toBase58());
            console.log("LUT creation txid:", txid);
        } catch (error) {
            panic("Error creating LUT:", error);
        }
    }

    // Generating enough keys to break out of the legacy transaction
    // size limit constraints, and add them to the LUT
    const KEYS_TO_GENERATE = 50;
    let randomPubkeys: web3.PublicKey[] = [];
    {
        try {
            for (let i = 0; i < KEYS_TO_GENERATE; i++) {
                randomPubkeys.push(web3.Keypair.generate().publicKey);
            }

            console.log(`Generated ${KEYS_TO_GENERATE} random public keys`);
            console.log('Random sample address', randomPubkeys[Math.floor(Math.random() * KEYS_TO_GENERATE)]!.toBase58());

            await LutManager.append(payer, lut!, randomPubkeys);

            // ensuring the lookup table is activated, otherwise it will throw an error:
            // "Transaction address table lookup uses an invalid index"
            await new Promise(resolve => setTimeout(resolve, 1000));
            console.log(`Appended a total of ${KEYS_TO_GENERATE} random public keys to LUT`);
        } catch (error) {
            panic("Error appending to LUT:", error);
        }
    }

    // Send a V0 transaction with many SystemProgram.transfer instructions
    {
        try {
            const lutAccount = await LutManager.get(lut!);
            if (!lutAccount) panic("LUT account not found");

            const instructions: web3.TransactionInstruction[] = [];
            for (let i = 0; i < KEYS_TO_GENERATE; i++) {
                const recipient = randomPubkeys[i];
                instructions.push(
                    web3.SystemProgram.transfer({
                        fromPubkey: payer.publicKey,
                        toPubkey: recipient!,
                        // enough to cover rent exemption for a new account
                        lamports: 0.00089088 * web3.LAMPORTS_PER_SOL,
                    })
                );
            }

            const txid = await TransactionManager.sendTransaction(
                'transfers',
                instructions,
                payer,
                lutAccount!
            );

            console.log("Sent V0 transaction with LUT, txid:", txid);
            console.log('See the signed transactions in the transactions directory.');
        } catch (error) {
            panic("Error sending V0 transaction:", error);
        }
    }
})()