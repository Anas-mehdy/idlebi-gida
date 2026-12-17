'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';

export interface CartItem {
  id: string;
  name: string;
  price: number | null;
  image_url: string | null;
  quantity: number;
  applied_offer?: string | null;
}

interface CartContextType {
  cart: CartItem[];
  addToCart: (product: { id: string; name: string; price: number | null; image_url: string | null; applied_offer?: string | null }) => void;
  removeFromCart: (productId: string) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
  syncCatalog: (owner: string, products: Pick<CartItem,'id'|'price'>[]) => void;
  totalQuantity: number;
  totalPrice: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  // Load cart from LocalStorage on mount
  useEffect(() => {
    try {
      const storedCart = localStorage.getItem('idelbi_cart');
      if (storedCart) {
        setCart(JSON.parse(storedCart));
      }
    } catch (error) {
      console.error('Failed to load cart from localStorage', error);
    }
    setIsLoaded(true);
  }, []);

  // Save cart to LocalStorage whenever it changes
  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('idelbi_cart', JSON.stringify(cart.map(item => ({ ...item, price: null }))));
    } catch (error) {
      console.error('Failed to save cart to localStorage', error);
    }
  }, [cart, isLoaded]);

  const syncCatalog = React.useCallback((owner: string, products: Pick<CartItem,'id'|'price'>[]) => {
    try {
      const previous = localStorage.getItem('cart_owner');
      localStorage.setItem('cart_owner', owner);
      if (previous && previous !== owner) { setCart([]); return; }
    } catch { /* storage unavailable */ }
    const prices = new Map(products.map(p => [p.id,p.price]));
    setCart(items => items.filter(item => prices.has(item.id))
      .map(item => ({...item, price: prices.get(item.id) ?? null})));
  }, []);

  const addToCart = (product: { id: string; name: string; price: number | null; image_url: string | null; applied_offer?: string | null }) => {
    setCart((prevCart) => {
      const existingItem = prevCart.find((item) => item.id === product.id);
      if (existingItem) {
        return prevCart.map((item) =>
          item.id === product.id ? { ...item, quantity: item.quantity + 1, applied_offer: product.applied_offer || item.applied_offer } : item
        );
      }
      return [...prevCart, { ...product, quantity: 1 }];
    });
  };


  const removeFromCart = (productId: string) => {
    setCart((prevCart) => {
      const existingItem = prevCart.find((item) => item.id === productId);
      if (!existingItem) return prevCart;
      if (existingItem.quantity === 1) {
        return prevCart.filter((item) => item.id !== productId);
      }
      return prevCart.map((item) =>
        item.id === productId ? { ...item, quantity: item.quantity - 1 } : item
      );
    });
  };

  const updateQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      setCart((prevCart) => prevCart.filter((item) => item.id !== productId));
    } else {
      setCart((prevCart) =>
        prevCart.map((item) =>
          item.id === productId ? { ...item, quantity } : item
        )
      );
    }
  };

  const clearCart = () => {
    setCart([]);
  };

  const totalQuantity = cart.reduce((total, item) => total + item.quantity, 0);
  const totalPrice = cart.reduce((total, item) => total + item.quantity * (item.price || 0), 0);

  return (
    <CartContext.Provider
      value={{
        cart,
        addToCart,
        removeFromCart,
        updateQuantity,
        clearCart,
        totalQuantity,
        syncCatalog,
        totalPrice,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
