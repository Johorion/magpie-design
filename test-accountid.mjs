// 验证 accountIdOf 能区分不同账号（回归测试：曾经恒为 "堆友" 导致覆盖）
import { readFileSync } from "node:fs";

const src = readFileSync("src/hooks.mjs", "utf8");

// 从 hooks.mjs 里把 accountIdOf 抠出来单独求值，避免拉起整个插件
const start = src.indexOf("function accountIdOf(");
const end = src.indexOf("\n}", start) + 2;
const fnText = src.slice(start, end);
const accountIdOf = new Function(`${fnText}; return accountIdOf;`)();

const cases = [
  { name: "有 userId", user: { userId: 12345, username: "张三" }, cookie: "", want: "12345" },
  { name: "只有 uid", user: { uid: "u-abc", username: "张三" }, cookie: "", want: "u-abc" },
  { name: "只有 username", user: { username: "李四" }, cookie: "", want: "李四" },
  { name: "只有 nickName", user: { nickName: "王五" }, cookie: "", want: "王五" },
  { name: "什么都没有，靠 cookie", user: {}, cookie: "a=1; uid=zzz9; b=2", want: "uid:zzz9" },
  { name: "空 user 空 cookie", user: {}, cookie: "", want: "" },
  { name: "userId 为 0 要跳过", user: { userId: 0, username: "赵六" }, cookie: "", want: "赵六" },
  { name: "userId 是字符串 null", user: { userId: "null", username: "钱七" }, cookie: "", want: "钱七" },
];

let pass = 0;
for (const c of cases) {
  const got = accountIdOf(c.user, c.cookie);
  const ok = got === c.want;
  if (ok) pass++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${c.name}: got=${JSON.stringify(got)} want=${JSON.stringify(c.want)}`);
}

// 关键断言：两个不同账号必须拿到不同 id
const a = accountIdOf({ userId: 111, username: "同一名字" }, "uid=aaa");
const b = accountIdOf({ userId: 222, username: "同一名字" }, "uid=bbb");
const distinct = a !== b;
console.log(`  ${distinct ? "PASS" : "FAIL"}  两个不同账号 id 不同: ${a} vs ${b}`);

// 关键断言：以前这两个都会是 "堆友"
const legacyA = "堆友", legacyB = "堆友";
console.log(`  (旧行为: 都变成 ${legacyA} / ${legacyB} -> 覆盖)`);

console.log(`\n  结果: ${pass}/${cases.length} 通过, 账号区分=${distinct ? "OK" : "失败"}`);
process.exit(pass === cases.length && distinct ? 0 : 1);
