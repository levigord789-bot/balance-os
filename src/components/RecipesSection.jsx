import React, { useState, useRef } from 'react';
import { supabase } from '../supabaseClient';
import {
  Camera,
  Loader2,
  Sparkles,
  ChevronRight,
  ChevronLeft,
  Search,
  X,
  ListChecks,
  Trash2,
  Pencil,
  Check,
} from 'lucide-react';
import {
  compressImageToBase64,
  normalizeRecipeList,
  parseExtractedRecipeJson,
} from '../utils/balanceHelpers';

export default function RecipesSection({
  session,
  darkMode,
  cardBg,
  subText,
  recipes,
  setRecipes,
  selectedRecipeCategory,
  setSelectedRecipeCategory,
  expandedRecipeId,
  setExpandedRecipeId,
  recipeSearch,
  setRecipeSearch,
  shoppingLists,
  quickList,
  onBatchAddShoppingItems,
  activeHouseholdId,
}) {
  const [recipeViewMode, setRecipeViewMode] = useState('cards');
  const [showAddRecipe, setShowAddRecipe] = useState(false);
  const [editingRecipeId, setEditingRecipeId] = useState(null);
  const [recipeEntryType, setRecipeEntryType] = useState('manual');
  const [recipeTitle, setRecipeTitle] = useState('');
  const [recipeCategory, setRecipeCategory] = useState('Baking');
  const [recipeIngredients, setRecipeIngredients] = useState('');
  const [recipeSteps, setRecipeSteps] = useState('');
  const [recipePhotoData, setRecipePhotoData] = useState(null);
  const [extractingRecipe, setExtractingRecipe] = useState(false);
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [recipeError, setRecipeError] = useState('');
  const [confirmDeleteRecipeId, setConfirmDeleteRecipeId] = useState(null);

  // Selective Ingredient Picker Modal
  const [ingredientModalRecipe, setIngredientModalRecipe] = useState(null);
  const [selectedIngIndices, setSelectedIngIndices] = useState([]);
  const [targetListIdForRecipe, setTargetListIdForRecipe] = useState('');
  const [sendingIngredients, setSendingIngredients] = useState(false);

  const recipePhotoInputRef = useRef(null);

  const clearRecipePhoto = () => {
    setRecipePhotoData(null);
    setRecipeError('');
    if (recipePhotoInputRef.current) {
      recipePhotoInputRef.current.value = '';
    }
  };

  const resetRecipeForm = () => {
    setEditingRecipeId(null);
    setRecipeTitle('');
    setRecipeCategory(selectedRecipeCategory || 'Baking');
    setRecipeIngredients('');
    setRecipeSteps('');
    clearRecipePhoto();
    setShowAddRecipe(false);
  };

  const handlePickRecipePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRecipeError('');
    try {
      const compressed = await compressImageToBase64(file);
      setRecipePhotoData({
        ...compressed,
        previewUrl: `data:${compressed.mimeType};base64,${compressed.base64}`,
      });
    } catch (err) {
      setRecipeError(err.message || 'Could not process recipe image.');
    }
  };

  const handleExtractRecipeFromPhoto = async () => {
    if (!recipePhotoData || extractingRecipe) return;
    setExtractingRecipe(true);
    setRecipeError('');
    try {
      const { data, error } = await supabase.functions.invoke('ai-finance-assistant', {
        body: {
          mode: 'extract_recipe',
          imageBase64: recipePhotoData.base64,
          mimeType: recipePhotoData.mimeType,
          prompt:
            'Extract this recipe clearly. Return JSON with keys: title, category ("Baking" or "Cooking"), ingredients (array of strings), steps (array of strings).',
        },
      });
      if (error || data?.error) {
        throw new Error(data?.error || error?.message || 'Could not extract recipe from photo.');
      }

      const rec = data?.title || data?.ingredients ? data : parseExtractedRecipeJson(data);
      if (rec) {
        if (rec.title) setRecipeTitle(String(rec.title).trim());
        if (rec.category) {
          setRecipeCategory(
            String(rec.category).toLowerCase().includes('cook') ? 'Cooking' : 'Baking'
          );
        }
        const ingList = normalizeRecipeList(rec.ingredients);
        if (ingList.length > 0) {
          setRecipeIngredients(ingList.join('\n'));
        }
        const stepList = normalizeRecipeList(rec.steps);
        if (stepList.length > 0) {
          setRecipeSteps(stepList.join('\n'));
        }
      } else if (data?.reply) {
        setRecipeSteps(String(data.reply).trim());
      } else {
        throw new Error('Could not read recipe text from screenshot.');
      }
    } catch (err) {
      setRecipeError(err.message || 'Recipe extraction failed.');
    } finally {
      setExtractingRecipe(false);
    }
  };

  const handleSaveRecipe = async (e) => {
    e.preventDefault();
    if (!recipeTitle.trim() || !session?.user || savingRecipe) return;
    setSavingRecipe(true);
    setRecipeError('');

    const ingArray = normalizeRecipeList(recipeIngredients);
    const stepArray = normalizeRecipeList(recipeSteps);

    try {
      if (editingRecipeId) {
        const updatePayload = {
          title: recipeTitle.trim(),
          category: recipeCategory,
          ingredients: ingArray,
          steps: stepArray,
        };

        let { data, error } = await supabase
          .from('recipes')
          .update(updatePayload)
          .eq('id', editingRecipeId)
          .select();

        // Fallback if Supabase columns are text instead of text[]/jsonb
        if (error && (error.code === '22P02' || error.code === '42804')) {
          const textFallback = {
            ...updatePayload,
            ingredients: ingArray.join('\n'),
            steps: stepArray.join('\n'),
          };
          const retry = await supabase
            .from('recipes')
            .update(textFallback)
            .eq('id', editingRecipeId)
            .select();
          data = retry.data;
          error = retry.error;
        }

        if (error) throw error;
        if (data?.length) {
          setRecipes((prev) => prev.map((r) => (r.id === editingRecipeId ? data[0] : r)));
        }
        resetRecipeForm();
        return;
      }

      const insertPayload = {
        user_id: session.user.id,
        title: recipeTitle.trim(),
        category: recipeCategory,
        ingredients: ingArray,
        steps: stepArray,
      };
      if (activeHouseholdId) insertPayload.household_id = activeHouseholdId;

      let { data, error } = await supabase.from('recipes').insert(insertPayload).select();

      // Fallback if household_id column is missing (42703) or columns are plain text
      if (error && error.code === '42703') {
        const { household_id: _omit, ...noHouseholdPayload } = insertPayload;
        const retry = await supabase.from('recipes').insert(noHouseholdPayload).select();
        data = retry.data;
        error = retry.error;
      }
      if (error && (error.code === '22P02' || error.code === '42804')) {
        const { household_id: _omit, ...basePayload } = insertPayload;
        const textFallback = {
          ...basePayload,
          ...(activeHouseholdId ? { household_id: activeHouseholdId } : {}),
          ingredients: ingArray.join('\n'),
          steps: stepArray.join('\n'),
        };
        const retry = await supabase.from('recipes').insert(textFallback).select();
        data = retry.data;
        error = retry.error;
      }

      if (error) throw error;
      if (data?.length) {
        setRecipes((prev) => [data[0], ...prev]);
        resetRecipeForm();
      } else {
        throw new Error('Recipe could not be saved.');
      }
    } catch (err) {
      setRecipeError(err.message || 'Could not save recipe.');
    } finally {
      setSavingRecipe(false);
    }
  };

  const handleStartEditRecipe = (recipe) => {
    setRecipeError('');
    setEditingRecipeId(recipe.id);
    setRecipeEntryType('manual');
    setRecipeTitle(recipe.title || '');
    setRecipeCategory(recipe.category === 'Cooking' ? 'Cooking' : 'Baking');
    setRecipeIngredients(normalizeRecipeList(recipe.ingredients).join('\n'));
    setRecipeSteps(normalizeRecipeList(recipe.steps).join('\n'));
    clearRecipePhoto();
    setShowAddRecipe(true);
  };

  const handleDeleteRecipe = async (id) => {
    const { error } = await supabase.from('recipes').delete().eq('id', id);
    if (!error) {
      setRecipes((prev) => prev.filter((r) => r.id !== id));
      if (expandedRecipeId === id) setExpandedRecipeId(null);
      setConfirmDeleteRecipeId(null);
    } else {
      setRecipeError(error.message || 'Could not delete recipe.');
    }
  };

  const openIngredientSelector = (recipe) => {
    const list = normalizeRecipeList(recipe.ingredients);
    setIngredientModalRecipe({ ...recipe, normalizedIngredients: list });
    setSelectedIngIndices(list.map((_, idx) => idx));
    setTargetListIdForRecipe(quickList?.id || shoppingLists[0]?.id || '');
  };

  const handleSendSelectedIngredients = async () => {
    if (!ingredientModalRecipe || !targetListIdForRecipe || sendingIngredients) return;
    const list =
      ingredientModalRecipe.normalizedIngredients ||
      normalizeRecipeList(ingredientModalRecipe.ingredients);
    const picked = selectedIngIndices.map((idx) => list[idx]).filter(Boolean);
    if (!picked.length) {
      setIngredientModalRecipe(null);
      return;
    }

    setSendingIngredients(true);
    try {
      let itemsToAdd = picked;
      try {
        const { data } = await supabase.functions.invoke('ai-finance-assistant', {
          body: { mode: 'clean_ingredients', ingredients: picked },
        });
        if (Array.isArray(data?.items) && data.items.length > 0) {
          itemsToAdd = data.items;
        }
      } catch {
        // Fallback to original ingredient text if AI is unreachable
      }
      await onBatchAddShoppingItems(targetListIdForRecipe, itemsToAdd);
      setIngredientModalRecipe(null);
    } finally {
      setSendingIngredients(false);
    }
  };

  const bakingCount = recipes.filter((r) => r.category === 'Baking').length;
  const cookingCount = recipes.filter((r) => r.category === 'Cooking').length;

  const visibleCategoryRecipes = recipes.filter((r) => {
    if (!selectedRecipeCategory || r.category !== selectedRecipeCategory) return false;
    const q = recipeSearch.trim().toLowerCase();
    if (!q) return true;
    const titleMatch = (r.title || '').toLowerCase().includes(q);
    const ingList = normalizeRecipeList(r.ingredients);
    const ingMatch = ingList.some((i) => i.toLowerCase().includes(q));
    return titleMatch || ingMatch;
  });

  const activeRecipeObj = recipes.find((r) => r.id === expandedRecipeId);

  const renderRecipeForm = () => (
    <form onSubmit={handleSaveRecipe} className={`border rounded-3xl p-5 space-y-3 ${cardBg}`}>
      <div className="flex items-center justify-between">
        <h3 className="font-serif font-bold text-base">
          {editingRecipeId ? 'Edit Recipe' : 'New Recipe'}
        </h3>
        <button
          type="button"
          onClick={resetRecipeForm}
          className="text-xs font-semibold text-slate-400 hover:text-rose-500"
        >
          Cancel
        </button>
      </div>

      {recipeError && (
        <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
          {recipeError}
        </p>
      )}

      {!editingRecipeId && (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setRecipeEntryType('manual')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
              recipeEntryType === 'manual'
                ? 'bg-emerald-700 text-white border-emerald-700'
                : darkMode
                ? 'border-zinc-800 bg-zinc-950'
                : 'border-slate-200 bg-slate-50'
            }`}
          >
            Manual Recipe
          </button>
          <button
            type="button"
            onClick={() => setRecipeEntryType('photo')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
              recipeEntryType === 'photo'
                ? 'bg-emerald-700 text-white border-emerald-700'
                : darkMode
                ? 'border-zinc-800 bg-zinc-950'
                : 'border-slate-200 bg-slate-50'
            }`}
          >
            <Camera className="w-3.5 h-3.5" /> From Screenshot
          </button>
        </div>
      )}

      {!editingRecipeId && recipeEntryType === 'photo' && (
        <div
          className={`rounded-2xl border border-dashed p-3.5 space-y-2.5 ${
            darkMode ? 'border-zinc-700 bg-zinc-950/60' : 'border-stone-300 bg-stone-50/70'
          }`}
        >
          <input
            ref={recipePhotoInputRef}
            type="file"
            accept="image/*"
            onChange={handlePickRecipePhoto}
            className="hidden"
          />

          {!recipePhotoData?.previewUrl ? (
            <button
              type="button"
              onClick={() => recipePhotoInputRef.current?.click()}
              className={`w-full py-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition ${
                darkMode
                  ? 'border-zinc-800 bg-zinc-900 hover:border-emerald-500'
                  : 'border-stone-200 bg-white hover:border-emerald-600'
              }`}
            >
              <Camera className="w-4 h-4 text-emerald-700" />
              <span>Choose Screenshot</span>
            </button>
          ) : (
            <div className="space-y-2.5">
              <div className="relative inline-block">
                <img
                  src={recipePhotoData.previewUrl}
                  alt="Recipe screenshot"
                  className="max-h-44 rounded-xl object-contain border border-stone-200/80 dark:border-zinc-800"
                />
                <button
                  type="button"
                  onClick={clearRecipePhoto}
                  className="absolute -top-2 -right-2 w-7 h-7 rounded-full bg-slate-900/90 hover:bg-rose-600 text-white shadow-md flex items-center justify-center transition"
                  title="Remove screenshot"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExtractRecipeFromPhoto}
                  disabled={extractingRecipe}
                  className="inline-flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold px-3.5 py-2 rounded-xl disabled:opacity-50"
                >
                  {extractingRecipe ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Extracting...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" /> Extract Text Into Recipe
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => recipePhotoInputRef.current?.click()}
                  disabled={extractingRecipe}
                  className={`text-xs font-semibold px-3 py-2 rounded-xl border transition ${
                    darkMode
                      ? 'border-zinc-800 bg-zinc-900 hover:border-emerald-500'
                      : 'border-stone-200 bg-white hover:border-emerald-600'
                  }`}
                >
                  Change Photo
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <input
          type="text"
          required
          placeholder="Recipe title"
          value={recipeTitle}
          onChange={(e) => setRecipeTitle(e.target.value)}
          className={`col-span-2 rounded-xl px-3 py-2 text-sm border ${
            darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-white border-stone-200'
          }`}
        />
        <select
          value={recipeCategory}
          onChange={(e) => setRecipeCategory(e.target.value)}
          className={`rounded-xl px-2.5 py-2 text-xs font-semibold border ${
            darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-white border-stone-200'
          }`}
        >
          <option value="Baking">Baking</option>
          <option value="Cooking">Cooking</option>
        </select>
      </div>

      <textarea
        rows={3}
        placeholder="Ingredients (one per line)"
        value={recipeIngredients}
        onChange={(e) => setRecipeIngredients(e.target.value)}
        className={`w-full rounded-xl px-3 py-2 text-xs border ${
          darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-white border-stone-200'
        }`}
      />

      <textarea
        rows={4}
        placeholder="Steps (one per line)"
        value={recipeSteps}
        onChange={(e) => setRecipeSteps(e.target.value)}
        className={`w-full rounded-xl px-3 py-2 text-xs border ${
          darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-white border-stone-200'
        }`}
      />

      <button
        type="submit"
        disabled={savingRecipe}
        className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-2.5 rounded-xl text-sm disabled:opacity-50"
      >
        {savingRecipe ? 'Saving...' : editingRecipeId ? 'Update Recipe' : 'Save Recipe'}
      </button>
    </form>
  );

  const renderIngredientModal = () => {
    if (!ingredientModalRecipe) return null;
    const modalIngredients =
      ingredientModalRecipe.normalizedIngredients ||
      normalizeRecipeList(ingredientModalRecipe.ingredients);

    return (
      <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-4">
        <div className={`w-full max-w-sm rounded-3xl p-5 border space-y-3.5 ${cardBg}`}>
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm truncate">
              Ingredients — {ingredientModalRecipe.title}
            </h3>
            <button type="button" onClick={() => setIngredientModalRecipe(null)}>
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSelectedIngIndices(modalIngredients.map((_, i) => i))}
                className="font-semibold text-emerald-700 hover:underline"
              >
                Select All
              </button>
              <button
                type="button"
                onClick={() => setSelectedIngIndices([])}
                className={`${subText} hover:underline`}
              >
                Clear
              </button>
            </div>

            <select
              value={targetListIdForRecipe}
              onChange={(e) => setTargetListIdForRecipe(e.target.value)}
              className={`rounded-xl px-2 py-1 text-xs border ${
                darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'
              }`}
            >
              {shoppingLists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div className="max-h-56 overflow-y-auto no-scrollbar space-y-1.5">
            {modalIngredients.length === 0 ? (
              <p className={`text-xs text-center py-4 ${subText}`}>No ingredients listed in this recipe.</p>
            ) : modalIngredients.map((ing, idx) => {
              const checked = selectedIngIndices.includes(idx);
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() =>
                    setSelectedIngIndices((prev) =>
                      checked ? prev.filter((i) => i !== idx) : [...prev, idx]
                    )
                  }
                  className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs border text-left ${
                    checked
                      ? 'border-emerald-600 bg-emerald-500/10 font-semibold'
                      : darkMode
                      ? 'border-zinc-800 opacity-60'
                      : 'border-slate-200 opacity-60'
                  }`}
                >
                  <span>{ing}</span>
                  {checked && <Check className="w-4 h-4 text-emerald-700 shrink-0" />}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={sendingIngredients || selectedIngIndices.length === 0 || !targetListIdForRecipe}
            onClick={handleSendSelectedIngredients}
            className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-2.5 rounded-xl text-sm disabled:opacity-50"
          >
            {sendingIngredients
              ? 'Sending...'
              : `Send Selected (${selectedIngIndices.length})`}
          </button>
        </div>
      </div>
    );
  };

  // ================= LANDING VIEW =================
  if (!selectedRecipeCategory && !expandedRecipeId) {
    return (
      <>
        <section className={`border rounded-3xl p-5 space-y-3.5 ${cardBg}`}>
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-serif font-bold text-lg tracking-tight">Kitchen Recipes</h2>
              <p className={`text-xs ${subText}`}>
                Extract from Instagram or Gemini screenshots, or write your own
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (showAddRecipe) {
                  resetRecipeForm();
                } else {
                  setEditingRecipeId(null);
                  setRecipeError('');
                  setShowAddRecipe(true);
                }
              }}
              className="bg-stone-900 dark:bg-emerald-700 text-white text-xs font-semibold px-3.5 py-2 rounded-xl shrink-0"
            >
              {showAddRecipe ? 'Close' : '+ Add Recipe'}
            </button>
          </div>
        </section>

        {showAddRecipe && renderRecipeForm()}

        <div className="space-y-3">
          {[
            { name: 'Baking', count: bakingCount, desc: 'Cakes, breads & pastries' },
            { name: 'Cooking', count: cookingCount, desc: 'Mains, sides & Shabbat dishes' },
          ].map((cat) => (
            <button
              key={cat.name}
              type="button"
              onClick={() => {
                setSelectedRecipeCategory(cat.name);
                setRecipeSearch('');
                resetRecipeForm();
              }}
              className={`w-full border rounded-3xl p-5 flex items-center justify-between text-left transition active:scale-[0.99] ${cardBg} hover:border-emerald-500/60`}
            >
              <div>
                <h3 className="font-serif font-bold text-lg">{cat.name}</h3>
                <p className={`text-xs mt-0.5 ${subText}`}>
                  {cat.count} {cat.count === 1 ? 'recipe' : 'recipes'} • {cat.desc}
                </p>
              </div>
              <ChevronRight className={`w-5 h-5 shrink-0 ${subText}`} />
            </button>
          ))}
        </div>

        {renderIngredientModal()}
      </>
    );
  }

  // ================= CATEGORY DRILL-DOWN VIEW =================
  if (selectedRecipeCategory && !expandedRecipeId) {
    return (
      <>
        <section className={`border rounded-3xl p-5 space-y-3.5 ${cardBg}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setSelectedRecipeCategory(null);
                  setRecipeSearch('');
                }}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold shrink-0 ${
                  darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-stone-200 hover:bg-stone-100'
                }`}
              >
                <ChevronLeft className="w-4 h-4" />
                Back
              </button>
              <div className="truncate">
                <h2 className="font-serif font-bold text-lg tracking-tight truncate">
                  {selectedRecipeCategory}
                </h2>
                <p className={`text-[11px] ${subText}`}>
                  {visibleCategoryRecipes.length}{' '}
                  {visibleCategoryRecipes.length === 1 ? 'recipe' : 'recipes'}
                </p>
              </div>
            </div>

            <div
              className={`inline-flex rounded-xl p-0.5 border shrink-0 ${
                darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-stone-100 border-stone-200'
              }`}
            >
              {[
                { id: 'cards', label: 'Cards' },
                { id: 'rows', label: 'Rows' },
              ].map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setRecipeViewMode(mode.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                    recipeViewMode === mode.id
                      ? 'bg-stone-900 text-white dark:bg-emerald-700'
                      : subText
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <Search className={`w-3.5 h-3.5 absolute left-3 top-3 ${subText}`} />
            <input
              type="text"
              placeholder={`Search ${selectedRecipeCategory.toLowerCase()} recipes or ingredients...`}
              value={recipeSearch}
              onChange={(e) => setRecipeSearch(e.target.value)}
              className={`w-full rounded-xl pl-8 pr-8 py-2 text-sm border focus:outline-none focus:border-emerald-500 ${
                darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-white border-stone-200'
              }`}
            />
            {recipeSearch && (
              <button
                type="button"
                onClick={() => setRecipeSearch('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-rose-500"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </section>

        {visibleCategoryRecipes.length === 0 ? (
          <div className={`border rounded-3xl p-6 text-center text-xs ${cardBg} ${subText}`}>
            No {selectedRecipeCategory.toLowerCase()} recipes found.
          </div>
        ) : recipeViewMode === 'cards' ? (
          <div className="space-y-3">
            {visibleCategoryRecipes.map((rec) => {
              const ingCount = normalizeRecipeList(rec.ingredients).length;
              return (
                <article
                  key={rec.id}
                  onClick={() => {
                    setConfirmDeleteRecipeId(null);
                    setExpandedRecipeId(rec.id);
                    setShowAddRecipe(false);
                  }}
                  className={`cursor-pointer border rounded-3xl p-5 flex items-center justify-between gap-2 transition active:scale-[0.99] ${cardBg} hover:border-emerald-500/60`}
                >
                  <div className="min-w-0 flex-1">
                    <h3 className="font-serif font-bold text-base truncate">{rec.title}</h3>
                    <p className={`text-[11px] mt-0.5 ${subText}`}>
                      {ingCount} {ingCount === 1 ? 'ingredient' : 'ingredients'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openIngredientSelector(rec);
                      }}
                      className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                        darkMode
                          ? 'border-zinc-700 bg-zinc-950 hover:border-emerald-500'
                          : 'border-stone-200 bg-white hover:border-emerald-500'
                      }`}
                    >
                      <ListChecks className="w-3.5 h-3.5 text-emerald-700" />
                      To List
                    </button>
                    <ChevronRight className={`w-4 h-4 ${subText}`} />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div
            className={`border rounded-3xl divide-y overflow-hidden ${cardBg} ${
              darkMode ? 'divide-zinc-800' : 'divide-stone-200/80'
            }`}
          >
            {visibleCategoryRecipes.map((rec) => (
              <div
                key={rec.id}
                onClick={() => {
                  setConfirmDeleteRecipeId(null);
                  setExpandedRecipeId(rec.id);
                  setShowAddRecipe(false);
                }}
                className="cursor-pointer px-4 py-3 flex items-center justify-between gap-2 hover:bg-emerald-500/5 transition"
              >
                <span className="font-serif font-bold text-sm truncate flex-1">{rec.title}</span>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openIngredientSelector(rec);
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      darkMode
                        ? 'border-zinc-700 bg-zinc-950 hover:border-emerald-500'
                        : 'border-stone-200 bg-white hover:border-emerald-500'
                    }`}
                  >
                    <ListChecks className="w-3 h-3 text-emerald-700" />
                    To List
                  </button>
                  <ChevronRight className={`w-4 h-4 ${subText}`} />
                </div>
              </div>
            ))}
          </div>
        )}

        {renderIngredientModal()}
      </>
    );
  }

  // ================= SINGLE RECIPE VIEW =================
  if (activeRecipeObj) {
    const displayIngredients = normalizeRecipeList(activeRecipeObj.ingredients);
    const displaySteps = normalizeRecipeList(activeRecipeObj.steps);

    return (
      <>
        {showAddRecipe && editingRecipeId === activeRecipeObj.id && renderRecipeForm()}

        <article className={`border rounded-3xl p-5 space-y-4 ${cardBg}`}>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setExpandedRecipeId(null);
                setConfirmDeleteRecipeId(null);
                resetRecipeForm();
              }}
              className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 ${
                darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-stone-200 hover:bg-stone-100'
              }`}
            >
              <ChevronLeft className="w-4 h-4" />
              Back
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openIngredientSelector(activeRecipeObj)}
                className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-950 hover:border-emerald-500'
                    : 'border-stone-200 bg-white hover:border-emerald-500'
                }`}
              >
                <ListChecks className="w-3.5 h-3.5 text-emerald-700" />
                To List
              </button>

              <button
                type="button"
                onClick={() => handleStartEditRecipe(activeRecipeObj)}
                className={`p-1.5 rounded-xl border text-slate-500 hover:text-emerald-700 ${
                  darkMode ? 'border-zinc-800' : 'border-stone-200'
                }`}
                title="Edit recipe"
              >
                <Pencil className="w-4 h-4" />
              </button>

              {confirmDeleteRecipeId === activeRecipeObj.id ? (
                <button
                  type="button"
                  onClick={() => handleDeleteRecipe(activeRecipeObj.id)}
                  className="inline-flex items-center gap-1 rounded-xl bg-rose-600 text-white px-2.5 py-1.5 text-xs font-semibold shrink-0"
                >
                  Confirm Delete
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteRecipeId(activeRecipeObj.id)}
                  className={`p-1.5 rounded-xl border text-slate-400 hover:text-rose-500 ${
                    darkMode ? 'border-zinc-800' : 'border-stone-200'
                  }`}
                  title="Delete recipe"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {recipeError && !showAddRecipe && (
            <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
              {recipeError}
            </p>
          )}

          <div>
            <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 mb-1.5">
              {activeRecipeObj.category}
            </span>
            <h2 className="font-serif font-bold text-xl leading-snug">{activeRecipeObj.title}</h2>
          </div>

          <div className="pt-3 border-t border-stone-200/70 dark:border-zinc-800 space-y-4 text-[15px] leading-relaxed">
            <div>
              <p className="font-bold text-base mb-1.5">Ingredients</p>
              <ul className="list-disc pl-5 space-y-1.5">
                {displayIngredients.map((ing, i) => (
                  <li key={i}>{ing}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-bold text-base mb-1.5">Steps</p>
              <ol className="list-decimal pl-5 space-y-2">
                {displaySteps.map((st, i) => (
                  <li key={i}>{st}</li>
                ))}
              </ol>
            </div>
          </div>
        </article>

        {renderIngredientModal()}
      </>
    );
  }

  return null;
}