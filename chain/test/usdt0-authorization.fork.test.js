// The real USD₮0 on a fork of X Layer: transferWithAuthorization logs AuthorizationUsed and then the
// Transfer. lib/payments/orders.ts (paysTheFee) relies on that order: the fee is the Transfer right
// after the authorization's AuthorizationUsed, never the one before it. Run:
//   npx cross-env FORK=1 npx hardhat test test/usdt0-authorization.fork.test.js
const { expect } = require('chai');
const { ethers, network } = require('hardhat');

const describeFork = process.env.FORK ? describe : describe.skip;
const USDT0 = '0x779ded0c9e1022225f8e0630b35a9b54be713736';
const ABI = [
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)'
];
const TYPEHASH = ethers.id('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)');

describeFork('USD₮0 transferWithAuthorization on forked X Layer', function () {
  it('logs AuthorizationUsed, then the Transfer', async function () {
    await network.provider.send('evm_mine');
    const [relayer, recipient] = await ethers.getSigners();
    const token = new ethers.Contract(USDT0, ABI, relayer);
    // A throwaway payer that exists only in memory; a zero-value transfer needs no balance.
    const payer = ethers.Wallet.createRandom();
    const nonce = ethers.hexlify(ethers.randomBytes(32));
    const validBefore = Math.floor(Date.now() / 1000) + 3600;
    const structHash = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32'],
      [TYPEHASH, payer.address, recipient.address, 0, 0, validBefore, nonce]
    ));
    const digest = ethers.keccak256(ethers.concat(['0x1901', await token.DOMAIN_SEPARATOR(), structHash]));
    const sig = payer.signingKey.sign(digest);

    const rc = await (await token.transferWithAuthorization(payer.address, recipient.address, 0, 0, validBefore, nonce, sig.v, sig.r, sig.s)).wait();
    const names = rc.logs
      .filter((log) => log.address.toLowerCase() === USDT0)
      .map((log) => { try { return token.interface.parseLog(log).name; } catch { return null; } })
      .filter(Boolean);
    expect(names).to.deep.equal(['AuthorizationUsed', 'Transfer']);
  });
});
