import { expect, mock, test } from "bun:test";
import { Basket } from "./basket";

test("adds up the prices", () => {
  const basket = new Basket();
  basket.add("tea", 4);
  basket.add("bread", 3);
  expect(basket.total).toBe(7);
});

test("refuses a negative price", () => {
  expect(() => new Basket().add("tea", -1)).toThrow(RangeError);
});

test("mocks are built in", () => {
  const send = mock((to: string) => `sent to ${to}`);
  send("ada");
  expect(send).toHaveBeenCalledWith("ada");
});
