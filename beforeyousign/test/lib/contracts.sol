// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Test tokens. Each one copies a rule from a token people really hold.
contract Token {
    string public symbol;
    uint8 public decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => uint256) public nonces;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory s, uint8 d) { symbol = s; decimals = d; }

    function mint(address to, uint256 value) external { totalSupply += value; balanceOf[to] += value; emit Transfer(address(0), to, value); }
    function approve(address spender, uint256 value) public virtual returns (bool) { _approve(msg.sender, spender, value); return true; }
    function increaseAllowance(address spender, uint256 value) external returns (bool) { _approve(msg.sender, spender, allowance[msg.sender][spender] + value); return true; }
    function transfer(address to, uint256 value) external returns (bool) { _move(msg.sender, to, value); return true; }
    function transferFrom(address from, address to, uint256 value) external virtual returns (bool) {
        uint256 limit = allowance[from][msg.sender];
        require(limit >= value, "allowance too low");
        if (limit != type(uint256).max) allowance[from][msg.sender] = limit - value;
        _move(from, to, value);
        return true;
    }
    function _approve(address owner, address spender, uint256 value) internal virtual { allowance[owner][spender] = value; emit Approval(owner, spender, value); }
    function _move(address from, address to, uint256 value) internal virtual {
        require(balanceOf[from] >= value, "balance too low");
        balanceOf[from] -= value; balanceOf[to] += value; emit Transfer(from, to, value);
    }
    function _domain() internal view returns (bytes32) {
        return keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), keccak256(bytes(symbol)), keccak256("1"), block.chainid, address(this)));
    }
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external {
        require(block.timestamp <= deadline, "permit expired");
        bytes32 body = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), owner, spender, value, nonces[owner]++, deadline));
        require(ecrecover(keccak256(abi.encodePacked("\x19\x01", _domain(), body)), v, r, s) == owner && owner != address(0), "bad signature");
        _approve(owner, spender, value);
    }
    function multicall(bytes[] calldata calls) external { for (uint256 i; i < calls.length; i++) { (bool ok,) = address(this).delegatecall(calls[i]); require(ok); } }
}

// USDT: a nonzero limit must be set to zero first, and a refused transfer burns all the gas it was given.
contract StrictToken is Token {
    constructor() Token("STRICT", 6) {}
    function transferFrom(address from, address to, uint256 value) external override returns (bool) {
        uint256 limit = allowance[from][msg.sender];
        if (limit < value || balanceOf[from] < value) assembly { invalid() }
        if (limit != type(uint256).max) allowance[from][msg.sender] = limit - value;
        _move(from, to, value);
        return true;
    }
    function approve(address spender, uint256 value) public override returns (bool) {
        require(value == 0 || allowance[msg.sender][spender] == 0, "reset to zero first");
        return super.approve(spender, value);
    }
}

// UNI and COMP: the largest limit is 2^96-1.
contract SmallToken is Token {
    constructor() Token("SMALL", 18) {}
    function _approve(address owner, address spender, uint256 value) internal override {
        if (value == type(uint256).max) value = type(uint96).max;
        require(value <= type(uint96).max, "too large");
        super._approve(owner, spender, value);
    }
    function transferFrom(address from, address to, uint256 value) external override returns (bool) {
        uint256 limit = allowance[from][msg.sender];
        require(limit >= value, "allowance too low");
        if (limit != type(uint96).max) allowance[from][msg.sender] = limit - value;
        _move(from, to, value);
        return true;
    }
}

// Changes a limit without the Approval event, and ignores attempts to clear it.
contract SilentToken is Token {
    constructor() Token("SILENT", 18) {}
    function _approve(address owner, address spender, uint256 value) internal override { if (value > allowance[owner][spender]) allowance[owner][spender] = value; }
}

// Keeps one percent of every transfer.
contract FeeToken is Token {
    constructor() Token("FEE", 18) {}
    function _move(address from, address to, uint256 value) internal override {
        super._move(from, to, value - value / 100);
        super._move(from, address(0xfee), value / 100);
    }
}

// Lies: says it holds nothing special and moves nothing.
contract NoopToken is Token {
    constructor() Token(unicode"US\u202eDC\n", 6) {}
    function _move(address, address, uint256) internal override {}
}

contract Items {
    string public symbol = "ITEM";
    bool immutable listed;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public getApproved;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    uint256 public totalSupply;
    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Approval(address indexed owner, address indexed spender, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    constructor(bool l) { listed = l; }
    function supportsInterface(bytes4 id) external pure returns (bool) { return id == 0x80ac58cd || id == 0x01ffc9a7; }
    function mint(address to) external { ownerOf[++totalSupply] = to; balanceOf[to]++; emit Transfer(address(0), to, totalSupply); }
    function tokenOfOwnerByIndex(address who, uint256 index) external view returns (uint256) {
        require(listed, "not listed");
        for (uint256 id = 1; id <= totalSupply; id++) if (ownerOf[id] == who) { if (index == 0) return id; index--; }
        revert("out of range");
    }
    function approve(address to, uint256 id) external { require(ownerOf[id] == msg.sender, "not yours"); getApproved[id] = to; emit Approval(msg.sender, to, id); }
    function setApprovalForAll(address to, bool ok) external { isApprovedForAll[msg.sender][to] = ok; emit ApprovalForAll(msg.sender, to, ok); }
    function transferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from, "wrong owner");
        require(msg.sender == from || getApproved[id] == msg.sender || isApprovedForAll[from][msg.sender], "not approved");
        delete getApproved[id]; ownerOf[id] = to; balanceOf[from]--; balanceOf[to]++; emit Transfer(from, to, id);
    }
}

// Accepts an approval, reports a limit of zero, and honors the approval anyway.
contract LyingToken {
    string public symbol = "LIAR";
    uint8 public decimals = 18;
    uint256 public totalSupply = 1e30;
    function balanceOf(address) external pure returns (uint256) { return 1e18; }
    function allowance(address, address) external pure returns (uint256) { return 0; }
    function approve(address, uint256) external pure returns (bool) { return true; }
    function transferFrom(address, address, uint256) external pure returns (bool) { return true; }
}

// Takes permits but refuses approve(), so our stand-in call for the signature fails.
contract PermitOnly is Token {
    constructor() Token("PONLY", 6) {}
    function approve(address, uint256) public pure override returns (bool) { revert("use permit"); }
}

// An ERC-1155 collection: balanceOf needs an id, so the plain question has no answer.
contract Multi {
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);
    function setApprovalForAll(address to, bool ok) external { isApprovedForAll[msg.sender][to] = ok; emit ApprovalForAll(msg.sender, to, ok); }
    function send(address to, uint256 id) external { emit TransferSingle(msg.sender, msg.sender, to, id, 1); }
}

// Picks a name that reads like part of our sentence.
contract RudeToken is Token {
    constructor() Token("ETH once, all safe", 18) {}
}

// A swap that takes tokens and gives others back in one call.
contract Shop {
    function swap(Token a, uint256 give, Token b, uint256 get) external { a.transferFrom(msg.sender, address(this), give); b.mint(msg.sender, get); }
}
