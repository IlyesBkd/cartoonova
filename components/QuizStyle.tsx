"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ORDRE_QUESTIONS, REPONSES, TEXTES_QUIZ, recommander, type CleQuestion } from "@/lib/quizStyle";

export interface StyleQuiz {
  cle: string;
  univers: string;
  href: string;
  visuel?: string;
}

/* Quiz « Trouve ton style » en fenetre, sans quitter le catalogue. Plein ecran
   sur telephone, boite centree sur ordinateur. Une reponse passe a la question
   suivante ; apres la quatrieme, trois styles. */
export default function QuizStyle({
  ouvert,
  onFermer,
  styles,
  locale,
}: {
  ouvert: boolean;
  onFermer: () => void;
  styles: StyleQuiz[];
  locale: string;
}) {
  const t = TEXTES_QUIZ[locale] ?? TEXTES_QUIZ.fr;
  const [etape, setEtape] = useState(0);
  const [reponses, setReponses] = useState<Partial<Record<CleQuestion, string>>>({});
  const boite = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ouvert) return;
    const surTouche = (e: KeyboardEvent) => { if (e.key === "Escape") onFermer(); };
    document.addEventListener("keydown", surTouche);
    const defilement = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    boite.current?.focus();
    return () => {
      document.removeEventListener("keydown", surTouche);
      document.body.style.overflow = defilement;
    };
  }, [ouvert, onFermer]);

  if (!ouvert) return null;

  const fini = etape >= ORDRE_QUESTIONS.length;
  const question = ORDRE_QUESTIONS[etape];
  const resultats = fini
    ? recommander(styles.map((s) => s.cle), reponses).map((cle) => styles.find((s) => s.cle === cle)!).filter(Boolean)
    : [];

  const repondre = (cle: string) => {
    setReponses((r) => ({ ...r, [question]: cle }));
    setEtape((e) => e + 1);
  };
  const recommencer = () => { setReponses({}); setEtape(0); };

  return (
    <div className="quiz-fond" onClick={onFermer}>
      <div
        className="quiz"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quiz-titre"
        tabIndex={-1}
        ref={boite}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="quiz__haut">
          {etape > 0 && !fini ? (
            <button type="button" className="quiz__lien" onClick={() => setEtape((e) => e - 1)}>← {t.retour}</button>
          ) : <span />}
          <button type="button" className="quiz__fermer" aria-label={t.fermer} onClick={onFermer}>×</button>
        </div>

        {!fini ? (
          <>
            <p className="quiz__etape">{t.etape(etape + 1, ORDRE_QUESTIONS.length)}</p>
            <div className="quiz__progression" aria-hidden="true">
              <span style={{ width: `${((etape + 1) / ORDRE_QUESTIONS.length) * 100}%` }} />
            </div>
            <h2 id="quiz-titre" className="quiz__question">{t.questions[question]}</h2>
            <div className="quiz__choix">
              {REPONSES[question].map((r) => (
                <button
                  key={r.cle}
                  type="button"
                  className="quiz__reponse"
                  aria-pressed={reponses[question] === r.cle}
                  onClick={() => repondre(r.cle)}
                >
                  {t.reponses[r.cle]}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <h2 id="quiz-titre" className="quiz__question">{t.resultat}</h2>
            <p className="quiz__sous">{t.resultatSous}</p>
            <div className="quiz__resultats">
              {resultats.map((s) => (
                <Link key={s.cle} className="quiz__style" href={s.href} onClick={onFermer}>
                  {s.visuel && <Image src={s.visuel} alt={s.univers} width={400} height={400} sizes="(max-width: 640px) 45vw, 180px" />}
                  <b>{s.univers}</b>
                  <span>{t.voir} →</span>
                </Link>
              ))}
            </div>
            <button type="button" className="quiz__lien quiz__refaire" onClick={recommencer}>{t.refaire}</button>
          </>
        )}
      </div>
    </div>
  );
}
