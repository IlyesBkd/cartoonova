"use client";

import { useState } from "react";
import { loadStripe } from "@stripe/stripe-js";
import { AddressElement, Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!);

type Props = {
  token: string;
  lang: string;
  montantCentimes: number;
  devise: string;
  pays: string[];
  /* Deja redige cote serveur : une fonction ne traverse pas la frontiere client. */
  textes: { adresse: string; payer: string; envoi: string; erreur: string };
};

/* Paiement du poster : adresse puis paiement, dans le meme formulaire. Le
   PaymentIntent n'est cree qu'au clic (mode differe de Stripe), une fois
   l'adresse validee : pas de paiement fantome a chaque visite de la page. */
export default function TirageClient(props: Props) {
  return (
    <Elements
      stripe={stripePromise}
      options={{
        mode: "payment",
        amount: props.montantCentimes,
        currency: props.devise.toLowerCase(),
        locale: props.lang as "fr",
        appearance: { theme: "stripe" },
      }}
    >
      <Formulaire {...props} />
    </Elements>
  );
}

function Formulaire({ token, lang, pays, textes }: Props) {
  const stripe = useStripe();
  const elements = useElements();
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState("");

  async function payer(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements || envoi) return;
    setEnvoi(true);
    setErreur("");
    try {
      const { error: invalide } = await elements.submit();
      if (invalide) throw new Error(invalide.message ?? textes.erreur);
      const adresse = await elements.getElement(AddressElement)?.getValue();
      if (!adresse?.complete) throw new Error(textes.erreur);
      const reponse = await fetch("/api/tirage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          adresse: { name: adresse.value.name, phone: adresse.value.phone, ...adresse.value.address },
        }),
      });
      const donnees = await reponse.json().catch(() => ({}));
      if (!reponse.ok || !donnees.clientSecret) throw new Error(donnees.error || textes.erreur);
      const { error } = await stripe.confirmPayment({
        elements,
        clientSecret: donnees.clientSecret,
        confirmParams: { return_url: `${window.location.origin}/success?lang=${lang}` },
      });
      // On n'arrive ici qu'en cas d'echec : sinon Stripe a deja redirige.
      if (error) throw new Error(error.message ?? textes.erreur);
    } catch (err) {
      setErreur(err instanceof Error ? err.message : textes.erreur);
      setEnvoi(false);
    }
  }

  return (
    <form onSubmit={payer} className="space-y-4">
      <p className="text-sm font-bold text-black">{textes.adresse}</p>
      <AddressElement options={{ mode: "shipping", allowedCountries: pays, fields: { phone: "always" }, validation: { phone: { required: "never" } } }} />
      <PaymentElement />
      {erreur && <p className="text-sm text-red-700">{erreur}</p>}
      <button
        type="submit"
        disabled={!stripe || envoi}
        className="w-full rounded-xl bg-black py-3 font-bold text-white disabled:opacity-60"
      >
        {envoi ? textes.envoi : textes.payer}
      </button>
    </form>
  );
}
