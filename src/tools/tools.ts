const BASE_URL = "https://lebenebeans-backend.onrender.com/api";
// const BASE_URL = "https://newlebenebk.lebenebeans.com/api";

export type CartType = {
  foodName: string;
  quantity: number;
  unitPrice: number;
};

export interface OrderInfo {
  order: CartType[];
  name: string;
  number: string;
  deliveryType: string;
  location: string;
  note: string;
  deliveryFee: number;
  foodCost: number;
  totalPrice: number;
  promoId?: number | null;
}

export type CreateOrderInput = OrderInfo;

export interface VerifyPaymentInput {
  reference: string;
}

export const lebeneTools = [
  {
    name: "get_close_order",
    description:
      "Checks if Lebene Beans is currently closed for orders or open and accepting orders.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "get_menu",
    description:
      "Retrieves the current Lebene Beans food menu, including item names, categories, and prices.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "get_location_lebene",
    description:
      "Retrieves all delivery locations Lebene Beans supports, including associated delivery fees.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "create_order",
    description:
      "Creates a confirmed customer order in the Lebene Beans backend. Only call after the customer has explicitly confirmed their order summary (items, total, delivery details) is correct and ready for checkout. Never call to preview pricing or before confirmation.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Customer's full name",
        },
        note: {
          type: "string",
          description: "Optional special instructions for the order",
        },
        order: {
          type: "array",
          description: "List of food items in the cart",
          items: {
            type: "object",
            properties: {
              foodName: {
                type: "string",
                description: "Name of the food item",
              },
              quantity: {
                type: "number",
                description: "Quantity ordered",
              },
              unitPrice: {
                type: "number",
                description: "Price per unit",
              },
            },
            required: ["foodName", "quantity", "unitPrice"],
          },
        },
        number: {
          type: "string",
          description: "Customer's phone number",
        },
        promoId: {
          type: ["number", "null"],
          description: "Applied promo ID, if any",
        },
        foodCost: {
          type: "number",
          description: "Subtotal of food items before delivery fee",
        },
        location: {
          type: "string",
          description: "Confirmed delivery location",
        },
        totalPrice: {
          type: "number",
          description: "Final order total including delivery fee",
        },
        deliveryFee: {
          type: "number",
          description: "Delivery fee for the selected location",
        },
        deliveryType: {
          type: "string",
          description: "Order fulfillment type, e.g. 'delivery' or 'pickup'",
        },
      },
      required: [
        "name",
        "order",
        "number",
        "foodCost",
        "location",
        "totalPrice",
        "deliveryFee",
        "deliveryType",
      ],
    },
  },
  {
    name: "verify_payment",
    description:
      "Verifies whether a payment for a Lebene Beans order was successfully completed, given a payment reference.",
    input_schema: {
      type: "object",
      properties: {
        reference: {
          type: "string",
          description:
            "The payment reference or transaction ID returned at checkout, used to confirm payment status",
        },
      },
      required: ["reference"],
    },
  },
] as const;

export async function getCloseOrder(): Promise<any> {
  const res = await fetch(`${BASE_URL}/orders/closeOrder`);
  if (!res.ok) throw new Error(`get_close_order failed: ${res.status}`);
  return res.json();
}

export async function getMenu(): Promise<any> {
  const res = await fetch(`${BASE_URL}/menus/menu`);
  if (!res.ok) throw new Error(`get_menu failed: ${res.status}`);
  return res.json();
}

export async function getLocationLebene(): Promise<any> {
  const res = await fetch(`${BASE_URL}/locations/location`);
  if (!res.ok) throw new Error(`get_location_lebene failed: ${res.status}`);
  return res.json();
}

export async function createOrder(input: CreateOrderInput): Promise<any> {
  const res = await fetch(`${BASE_URL}/orders/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`create_order failed: ${res.status}`);
  return res.json();
}

export async function verifyPayment(input: VerifyPaymentInput): Promise<any> {
  const res = await fetch(
    `${BASE_URL}/orders/verify/${encodeURIComponent(input.reference)}`,
  );
  if (!res.ok) throw new Error(`verify_payment failed: ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// Dispatcher — call by tool name + the input the model provided
// ---------------------------------------------------------------------------

export async function executeLebeneTool(
  name: string,
  input: Record<string, any>,
): Promise<any> {
  switch (name) {
    case "get_close_order":
      return getCloseOrder();
    case "get_menu":
      return getMenu();
    case "get_location_lebene":
      return getLocationLebene();
    case "create_order":
      return createOrder(input as CreateOrderInput);
    case "verify_payment":
      return verifyPayment(input as VerifyPaymentInput);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
